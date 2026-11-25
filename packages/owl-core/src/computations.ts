import { debug, debugLog } from "./debug";
import { OwlError } from "./owl_error";

export interface ReadonlyReactiveValue<TRead> {
  (): TRead;
}

export interface ReactiveValue<TRead, TWrite = TRead> extends ReadonlyReactiveValue<TRead> {
  set(nextValue: TWrite): void;
}

export type Equals<T> = false | ((a: T, b: T) => boolean);

function neverEqual() {
  return false;
}

export function toEqualsFn<T>(equals: Equals<T> | undefined): (a: T, b: T) => boolean {
  if (equals === false) {
    return neverEqual;
  }
  if (!equals) {
    return Object.is;
  }
  return (a, b) => untrack(() => equals(a, b));
}

export enum ComputationState {
  EXECUTED = 0,
  STALE = 1,
  PENDING = 2,
  RUNNING = 3,
}

export class Link {
  dep: Atom;
  sub: ComputationAtom;
  version: number;
  prevDep: Link | undefined;
  nextDep: Link | undefined;
  prevSub: Link | undefined;
  nextSub: Link | undefined;
  rollback: Link | undefined;
  seen: unknown;

  constructor(
    dep: Atom,
    sub: ComputationAtom,
    version: number,
    prevDep: Link | undefined,
    nextDep: Link | undefined,
    rollback: Link | undefined
  ) {
    this.dep = dep;
    this.sub = sub;
    this.version = version;
    this.prevDep = prevDep;
    this.nextDep = nextDep;
    this.prevSub = undefined;
    this.nextSub = undefined;
    this.rollback = rollback;
    this.seen = seenValue(dep);
  }
}

function seenValue(dep: Atom): unknown {
  return dep.isDerived ? undefined : dep.value;
}

const DEAD = -1;
const WRITTEN = -2;

export interface AtomHolder {
  release(atom: Atom): void;
}

export interface Atom<T = any> {
  value: T;
  subs: Link | undefined;
  subsTail: Link | undefined;
  activeLink: Link | undefined;
  isDerived: boolean;
  holder: AtomHolder | undefined;
}

export interface ComputationAtom<T = any> extends Atom<T> {
  compute: () => T;
  onUpdated?: () => void;
  deps: Link | undefined;
  depsTail: Link | undefined;
  version: number;
  prepared: boolean;
  tracksElsewhere: boolean;
  observed: Set<Atom> | null;
  lateReads: Set<Atom> | null;
  state: ComputationState;
  immediate: boolean;
  notifiesWithoutRecompute: boolean;
  owned: Set<() => void> | null;
  owner: ComputationAtom | null;
  isEffect: boolean;
  running: boolean;
  checking: boolean;
  ownerDepth: number;
  forward: boolean;
  name: string;
}

export function createAtom<T, K extends string>(value: T, type: K): Atom<T> & { type: K } {
  return {
    type,
    value,
    subs: undefined,
    subsTail: undefined,
    activeLink: undefined,
    isDerived: false,
    holder: undefined,
  };
}

// A source a running effect read and then saw written still has that effect
// as an observer: its link is WRITTEN until the run ends.
function isLive(link: Link): boolean {
  return link.version === link.sub.version || link.version === WRITTEN;
}

export function hasObservers(atom: Atom): boolean {
  for (let link = atom.subs; link !== undefined; link = link.nextSub) {
    if (isLive(link)) {
      return true;
    }
  }
  return false;
}

export function observersOf(atom: Atom): ComputationAtom[] {
  const result: ComputationAtom[] = [];
  for (let link = atom.subs; link !== undefined; link = link.nextSub) {
    if (isLive(link)) {
      result.push(link.sub);
    }
  }
  return result;
}

export function sourcesOf(computation: ComputationAtom): Atom[] {
  const result: Atom[] = [];
  for (let link = computation.deps; link !== undefined; link = link.nextDep) {
    if (link.dep !== writeMark) {
      result.push(link.dep);
    }
  }
  return result;
}

export const atomSymbol = Symbol("Atom");

export const scopeStack: object[] = [];

let currentOwner: ComputationAtom | undefined;

let observers: ComputationAtom[] = [];
let immediateObservers: ComputationAtom[] = [];
let currentComputation: ComputationAtom | undefined;
let pendingDisposals = new Set<ComputationAtom>();
const graphWalk: ComputationAtom[] = [];

export function createComputation(
  compute: () => any,
  isDerived: boolean,
  state: ComputationState = ComputationState.STALE,
  immediate: boolean = false,
  name: string = ""
): ComputationAtom {
  return {
    value: undefined,
    subs: undefined,
    subsTail: undefined,
    activeLink: undefined,
    isDerived,
    holder: undefined,
    compute,
    onUpdated: undefined,
    deps: undefined,
    depsTail: undefined,
    version: 0,
    prepared: false,
    tracksElsewhere: false,
    observed: null,
    lateReads: null,
    state,
    immediate,
    notifiesWithoutRecompute: false,
    owned: null,
    owner: null,
    isEffect: false,
    running: false,
    checking: false,
    ownerDepth: 0,
    forward: false,
    name,
  };
}

let currentObserver: ComputationAtom | undefined;

export function isObserving(): boolean {
  return currentComputation !== undefined || currentObserver !== undefined;
}

export function onReadAtom(atom: Atom) {
  const sub = currentComputation;
  if (sub !== undefined) {
    const tail = sub.depsTail;
    if (tail === undefined || tail.dep !== atom) {
      track(atom, sub, tail);
    }
  }
  const observer = currentObserver;
  if (observer !== undefined && observer !== sub) {
    if (observer.running) {
      const tail = observer.depsTail;
      if (tail === undefined || tail.dep !== atom) {
        track(atom, observer, tail);
      }
      return;
    }
    if (observer.state !== ComputationState.EXECUTED) {
      (observer.lateReads ??= new Set()).add(atom);
    }
    const observed = (observer.observed ??= observedSources(observer));
    if (!observed.has(atom)) {
      observed.add(atom);
      const tail = observer.depsTail;
      const link = new Link(atom, observer, observer.version, tail, undefined, undefined);
      if (tail !== undefined) {
        tail.nextDep = link;
      } else {
        observer.deps = link;
      }
      observer.depsTail = link;
      appendSub(atom, link);
    }
  }
}

function track(dep: Atom, sub: ComputationAtom, tail: Link | undefined) {
  const version = sub.version;
  let active = dep.activeLink;
  // A source's active link is never dead: unlinking a link moves it to the
  // live rollback (liveRollback), so a dead one is never reused here.
  if (debug.invariant && active !== undefined && active.version === DEAD) {
    throw new OwlError(`invariant: a source read by ${sub.name} has a dead active link`);
  }
  if (active !== undefined && active.sub === sub) {
    if (active.version !== version) {
      if (active.version === WRITTEN) {
        readAgainAfterWrite(active);
      } else {
        reuse(active, sub, tail, version);
      }
    }
    return;
  }
  const next = tail !== undefined ? tail.nextDep : sub.deps;
  if (next !== undefined) {
    if (next.dep === dep) {
      next.version = version;
      next.seen = seenValue(dep);
      next.rollback = active;
      dep.activeLink = next;
      sub.depsTail = next;
      return;
    }
    if (!sub.prepared) {
      sub.prepared = true;
      for (let link: Link | undefined = next; link !== undefined; link = link.nextDep) {
        const source: Atom = link.dep;
        if (source.activeLink !== link) {
          link.rollback = source.activeLink;
          source.activeLink = link;
        }
      }
      active = dep.activeLink;
      if (active !== undefined && active.sub === sub) {
        reuse(active, sub, tail, version);
        return;
      }
    }
  }
  const link = new Link(dep, sub, version, tail, next, active);
  if (next !== undefined) {
    next.prevDep = link;
  }
  if (tail !== undefined) {
    tail.nextDep = link;
  } else {
    sub.deps = link;
  }
  sub.depsTail = link;
  dep.activeLink = link;
  appendSub(dep, link);
}

function readAgainAfterWrite(link: Link) {
  link.seen = seenValue(link.dep);
  if (debug.reactivity) {
    debugLog("reactivity", `${link.sub.name} reads again a source written during its run`);
  }
}

const writeMark = createAtom(undefined, "write mark");

function writtenWhileRunning(computation: ComputationAtom, link: Link) {
  link.version = WRITTEN;
  if (computation.depsTail === link) {
    const mark = new Link(writeMark, computation, WRITTEN, link, link.nextDep, undefined);
    if (link.nextDep !== undefined) {
      link.nextDep.prevDep = mark;
    }
    link.nextDep = mark;
    computation.depsTail = mark;
  }
}

function endWrittenLinks(computation: ComputationAtom) {
  for (let link = computation.deps; link !== undefined; link = link.nextDep) {
    if (link.version !== WRITTEN) {
      continue;
    }
    if (link.dep !== writeMark) {
      link.version = computation.version;
      continue;
    }
    const prevDep = link.prevDep!;
    const nextDep = link.nextDep;
    prevDep.nextDep = nextDep;
    if (nextDep !== undefined) {
      nextDep.prevDep = prevDep;
    } else {
      computation.depsTail = prevDep;
    }
  }
}

function reuse(link: Link, sub: ComputationAtom, tail: Link | undefined, version: number) {
  link.version = version;
  link.seen = seenValue(link.dep);
  const next = tail !== undefined ? tail.nextDep : sub.deps;
  if (link !== next) {
    const prevDep = link.prevDep;
    const nextDep = link.nextDep;
    prevDep!.nextDep = nextDep;
    if (nextDep !== undefined) {
      nextDep.prevDep = prevDep;
    }
    link.prevDep = tail;
    link.nextDep = next;
    next!.prevDep = link;
    if (tail !== undefined) {
      tail.nextDep = link;
    } else {
      sub.deps = link;
    }
  }
  sub.depsTail = link;
}

function appendSub(dep: Atom, link: Link) {
  const subsTail = dep.subsTail;
  link.prevSub = subsTail;
  if (subsTail !== undefined) {
    subsTail.nextSub = link;
  } else {
    dep.subs = link;
  }
  dep.subsTail = link;
}

// A dead link keeps its rollback: a nested run that saved it hands the source
// back past it to the live computation around.
function liveRollback(link: Link | undefined): Link | undefined {
  while (link !== undefined && link.version === DEAD) {
    link = link.rollback;
  }
  return link;
}

function unlinkSub(link: Link) {
  const dep = link.dep;
  const prevSub = link.prevSub;
  const nextSub = link.nextSub;
  if (prevSub !== undefined) {
    prevSub.nextSub = nextSub;
  } else {
    dep.subs = nextSub;
  }
  if (nextSub !== undefined) {
    nextSub.prevSub = prevSub;
  } else {
    dep.subsTail = prevSub;
  }
  link.version = DEAD;
  if (dep.activeLink === link) {
    dep.activeLink = liveRollback(link.rollback);
  }
  if (dep.subs === undefined && dep.holder !== undefined) {
    dep.holder.release(dep);
  }
}

export function withObserver<T>(observer: ComputationAtom, fn: () => T): T {
  const previousObserver = currentObserver;
  currentObserver = observer;
  try {
    return fn();
  } finally {
    currentObserver = previousObserver;
  }
}

export function trackLateReads(observer: ComputationAtom) {
  const late = observer.lateReads;
  if (late !== null) {
    observer.lateReads = null;
    if (debug.reactivity) {
      debugLog("reactivity", `${observer.name} keeps ${late.size} read(s) made before it ran`);
    }
    for (const atom of late) {
      onReadAtom(atom);
    }
  }
}

// Counts writes, for a check to know whether one happened while it ran.
let writes = 0;

export function onWriteAtom(atom: Atom, comparable: boolean = false) {
  writes++;
  if (debug.reactivity) {
    const names = observerNames(atom);
    debugLog("reactivity", `write, ${names.length} observer(s)`, names);
  }
  for (let link = atom.subs; link !== undefined; link = link.nextSub) {
    const ctx = link.sub;
    if (link.version === ctx.version) {
      const state = ctx.state;
      if (state === ComputationState.EXECUTED || ctx.forward) {
        if (ctx.isDerived) {
          markDownstream(ctx);
        } else if (ctx.immediate) {
          immediateObservers.push(ctx);
        } else {
          queueEffect(ctx);
        }
      } else {
        if (state === ComputationState.RUNNING) {
          invalidatedWhileRunning(ctx);
        }
        if (ctx.running && !ctx.isDerived) {
          writtenWhileRunning(ctx, link);
        }
      }
    } else if (link.version !== WRITTEN) {
      continue;
    }
    ctx.state =
      comparable && ctx.state !== ComputationState.STALE && !ctx.notifiesWithoutRecompute
        ? ComputationState.PENDING
        : ComputationState.STALE;
    if (ctx.isDerived && ctx.subs === undefined) {
      queueDisposal(ctx);
    }
  }
  let errors: unknown[] | null = null;
  if (immediateObservers.length && !batchDepth) {
    const toRun = immediateObservers;
    immediateObservers = [];
    errors = updateEach(toRun);
  }
  if (flushWanted && !flushScheduled) {
    scheduleFlush();
  }
  rethrow(errors);
}

// What a getter reads that nothing tracks (Date.now(), storage) is told by
// hand: the computed is notified as through a write to one of its sources.
export function invalidateComputation(computation: ComputationAtom) {
  const source = createAtom(undefined, "trigger");
  source.subs = source.subsTail = new Link(
    source,
    computation,
    computation.version,
    undefined,
    undefined,
    undefined
  );
  onWriteAtom(source);
}

let batchDepth = 0;

export function batch<T>(fn: () => T): T {
  batchDepth++;
  let completed = false;
  try {
    const result = fn();
    completed = true;
    return result;
  } finally {
    if (--batchDepth === 0 && immediateObservers.length) {
      runImmediates(completed, "batch end");
    }
  }
}

function runImmediates(completed: boolean, why: string) {
  const toRun = immediateObservers;
  immediateObservers = [];
  if (debug.effect) {
    debugLog("effect", `${why}, ${toRun.length} immediate effect(s)`);
  }
  const errors = updateEach(toRun);
  if (completed) {
    rethrow(errors);
  } else if (errors) {
    for (const error of errors) {
      Promise.reject(error);
    }
  }
}

function updateEach(computations: ComputationAtom[]): unknown[] | null {
  let errors: unknown[] | null = null;
  for (let i = 0; i < computations.length; i++) {
    errors = updateOwnerFirst(computations[i], errors);
  }
  return errors;
}

function updateOwnerFirst(
  computation: ComputationAtom,
  errors: unknown[] | null
): unknown[] | null {
  while (computation.state !== ComputationState.EXECUTED) {
    let first: ComputationAtom | null = null;
    for (let owner = computation.owner; owner !== null; owner = owner.owner) {
      if (
        owner.state !== ComputationState.EXECUTED &&
        !owner.running &&
        !owner.checking &&
        (owner.isDerived || owner.immediate === computation.immediate)
      ) {
        first = owner;
      }
    }
    if (first !== null && debug.effect) {
      debugLog("effect", `run owner ${first.name} before ${computation.name}`);
    }
    try {
      updateComputation(first ?? computation);
    } catch (error) {
      (errors ||= []).push(error);
    }
    if (first === null) {
      break;
    }
  }
  return errors;
}

function rethrow(errors: unknown[] | null) {
  if (errors) {
    for (let i = 1; i < errors.length; i++) {
      Promise.reject(errors[i]);
    }
    throw errors[0];
  }
}

let flushScheduled = false;

let flushWanted = false;

function queueEffect(computation: ComputationAtom) {
  observers.push(computation);
  flushWanted = true;
}

function queueDisposal(computation: ComputationAtom) {
  const queued = pendingDisposals.size;
  pendingDisposals.add(computation);
  if (pendingDisposals.size !== queued) {
    flushWanted = true;
  }
}

function scheduleFlush() {
  flushScheduled = true;
  flushWanted = false;
  Promise.resolve().then(processEffects);
}

function processEffects() {
  flushScheduled = false;
  flushWanted = false;
  const pending = observers;
  observers = [];
  if (debug.effect) {
    debugLog(
      "effect",
      `flush ${pending.length} effect(s)`,
      pending.map((c) => c.name)
    );
  }
  let errors = updateEach(pending);
  if (pendingDisposals.size !== 0) {
    const candidates = pendingDisposals;
    pendingDisposals = new Set();
    for (const computation of candidates) {
      if (!hasObservers(computation)) {
        if (debug.computed) {
          debugLog("computed", `dispose unobserved ${computation.name}`);
        }
        try {
          disposeComputation(computation);
        } catch (error) {
          (errors ||= []).push(error);
        }
      }
    }
  }
  rethrow(errors);
}

export function getCurrentComputation() {
  return currentComputation;
}

export function setComputation(computation: ComputationAtom | undefined) {
  currentComputation = computation;
}

// Bringing a computed up to date is a batch: the immediate effects a write
// or a change queues meanwhile run once the outermost computed is, never in
// the middle of an evaluation they could read.
export function updateComputation(computation: ComputationAtom) {
  if (computation.state === ComputationState.EXECUTED) {
    return;
  }
  if (!computation.isDerived || computation.running || batchDepth !== 0) {
    refresh(computation);
    return;
  }
  batchDepth++;
  let completed = false;
  try {
    refresh(computation);
    completed = true;
  } finally {
    if (--batchDepth === 0 && immediateObservers.length) {
      runImmediates(completed, `${computation.name} up to date`);
    }
  }
}

function refresh(computation: ComputationAtom) {
  const state = computation.state;
  if (computation.running) {
    if (debug.error) {
      debugLog("error", `cycle: ${computation.name}`);
    }
    throw new OwlError(
      `Cycle detected: ${computation.name || "a computation"} reads its own value`
    );
  }
  if (state === ComputationState.PENDING) {
    const writesBefore = writes;
    checkSources(computation);
    if (computation.state !== ComputationState.STALE) {
      computation.state = ComputationState.EXECUTED;
      computation.forward = false;
      if (writes !== writesBefore) {
        // a source written during the check (by a getter, or an immediate
        // effect, it ran), after it was checked, forwards the next write, as
        // after a run
        forwardPendingSources(computation);
      }
      callOnUpdated(computation);
      return;
    }
  }
  computation.state = ComputationState.RUNNING;
  computation.forward = false;
  computation.running = true;
  if (computation.isEffect ? debug.effect : computation.isDerived && debug.computed) {
    debugLog(computation.isEffect ? "effect" : "computed", `run ${computation.name}`);
  }
  let releaseFailure: { error: unknown } | null = null;
  try {
    if (computation.owned !== null && !computation.isEffect && !computation.tracksElsewhere) {
      releaseFailure = releaseOwned(computation, "runs again");
    }
    computation.value = computation.tracksElsewhere
      ? detachAndRun(computation)
      : runTracked(computation, computation.compute);
  } catch (error) {
    if (debug.error) {
      debugLog("error", `${computation.name} threw`, error);
    }
    if (releaseFailure) {
      Promise.reject(releaseFailure.error);
    }
    throw error;
  } finally {
    computation.running = false;
    if (computation.state === ComputationState.RUNNING) {
      computation.state = ComputationState.EXECUTED;
    } else {
      endInvalidatedRun(computation);
    }
  }
  callOnUpdated(computation, releaseFailure);
  if (releaseFailure) {
    if (computation.isDerived) {
      Promise.reject(releaseFailure.error);
    } else {
      throw releaseFailure.error;
    }
  }
}

function checkSources(computation: ComputationAtom) {
  // an owner being checked may not run: what it owns does not wait for it
  computation.checking = true;
  try {
    for (let link = computation.deps; link !== undefined; link = link.nextDep) {
      const source = link.dep as ComputationAtom;
      if (!source.isDerived) {
        if (!Object.is(link.seen, source.value)) {
          computation.state = ComputationState.STALE;
          return;
        }
        continue;
      }
      updateComputation(source);
      // stale, or disposed by what bringing the source up to date ran
      if (computation.state !== ComputationState.PENDING) {
        return;
      }
    }
  } catch (error) {
    if (debug.error) {
      debugLog("error", `${computation.name}: a source threw`, error);
    }
    computation.state = ComputationState.EXECUTED;
    computation.forward = false;
    throw error;
  } finally {
    computation.checking = false;
  }
}

function callOnUpdated(computation: ComputationAtom, releaseFailure?: { error: unknown } | null) {
  const callback = computation.onUpdated;
  if (!callback) return;
  try {
    runUnowned(callback);
  } catch (error) {
    if (debug.error) {
      debugLog("error", `${computation.name} notification failed`, error);
    }
    if (releaseFailure) {
      Promise.reject(releaseFailure.error);
    }
    throw error;
  }
}

export function releaseOwned(computation: ComputationAtom, why: string): { error: unknown } | null {
  if (debug.effect) {
    debugLog(
      "effect",
      `${computation.name} ${why}: dispose ${computation.owned!.size} effect(s) it created`
    );
  }
  try {
    runUnowned(disposeOwned, computation);
    return null;
  } catch (error) {
    return { error };
  }
}

function detachAndRun(computation: ComputationAtom) {
  computation.version++;
  return runUnowned(computation.compute);
}

function forwardThrough(computation: ComputationAtom) {
  computation.forward = false;
  if (debug.reactivity) {
    debugLog("reactivity", `forward through ${computation.name}`);
  }
}

function invalidatedWhileRunning(computation: ComputationAtom) {
  if (debug.reactivity) {
    debugLog("reactivity", `${computation.name} invalidated by a write during its run`);
  }
}

function endInvalidatedRun(computation: ComputationAtom) {
  if (computation.isDerived) {
    computation.forward = true;
    if (debug.computed) {
      debugLog("computed", `${computation.name} ends out of date, a write reached it while it ran`);
    }
  } else {
    computation.state = ComputationState.EXECUTED;
  }
  forwardPendingSources(computation);
}

// A computation that ends up to date on sources a write put out of date
// meanwhile keeps what it read: those sources pass the next write on to it.
function forwardPendingSources(computation: ComputationAtom) {
  const stack = graphWalk;
  stack.push(computation);
  let current: ComputationAtom | undefined;
  while ((current = stack.pop())) {
    for (let link = current.deps; link !== undefined; link = link.nextDep) {
      const source = link.dep as ComputationAtom;
      if (source.isDerived && source.state !== ComputationState.EXECUTED && !source.forward) {
        if (debug.reactivity) {
          debugLog(
            "reactivity",
            `${source.name} forwards the next write, ${computation.name} read it`
          );
        }
        source.forward = true;
        stack.push(source);
      }
    }
  }
}

export function runTracked<T>(computation: ComputationAtom, fn: () => T): T {
  const previousComputation = currentComputation;
  const previousObserver = currentObserver;
  computation.version++;
  computation.ownerDepth = scopeStack.length;
  computation.depsTail = undefined;
  computation.prepared = false;
  currentComputation = computation;
  currentObserver = undefined;
  try {
    return fn();
  } finally {
    currentComputation = previousComputation;
    currentObserver = previousObserver;
    endTracking(computation);
  }
}

export function getOwner(): ComputationAtom | undefined {
  const owner = currentComputation ?? currentOwner;
  return owner !== undefined && owner.ownerDepth === scopeStack.length ? owner : undefined;
}

function endTracking(computation: ComputationAtom) {
  const tail = computation.depsTail;
  let link = tail !== undefined ? tail.nextDep : computation.deps;
  if (link !== undefined) {
    if (tail !== undefined) {
      tail.nextDep = undefined;
    } else {
      computation.deps = undefined;
    }
    do {
      const next: Link | undefined = link.nextDep;
      unlinkSub(link);
      const dep = link.dep as ComputationAtom;
      if (dep.isDerived && dep.subs === undefined) {
        unread(dep, computation);
      }
      link = next;
    } while (link !== undefined);
  }
  for (link = computation.deps; link !== undefined; link = link.nextDep) {
    link.dep.activeLink = liveRollback(link.rollback);
    link.rollback = undefined;
  }
  if (computation.running && computation.state !== ComputationState.RUNNING) {
    endWrittenLinks(computation);
  }
  computation.observed = null;
}

function unread(computed: ComputationAtom, reader: ComputationAtom) {
  if (debug.computed) {
    debugLog("computed", `${computed.name} unread by ${reader.name}, disposed at the flush`);
  }
  queueDisposal(computed);
  if (!flushScheduled) {
    scheduleFlush();
  }
}

function observedSources(observer: ComputationAtom): Set<Atom> {
  const result = new Set<Atom>();
  for (let link = observer.deps; link !== undefined; link = link.nextDep) {
    result.add(link.dep);
  }
  return result;
}

export function removeSources(computation: ComputationAtom) {
  let link = computation.deps;
  computation.deps = undefined;
  computation.depsTail = undefined;
  computation.observed = null;
  computation.lateReads = null;
  let failure: { error: unknown } | null = null;
  while (link !== undefined) {
    const next: Link | undefined = link.nextDep;
    unlinkSub(link);
    const source = link.dep as ComputationAtom;
    if (source.isDerived && !source.running && !hasObservers(source)) {
      if (debug.computed) {
        debugLog("computed", `dispose ${source.name}, ${computation.name} was its last observer`);
      }
      try {
        disposeComputation(source);
      } catch (error) {
        failure ||= { error };
      }
    }
    link = next;
  }
  if (failure) {
    throw failure.error;
  }
}

export function disposeComputation(computation: ComputationAtom) {
  let failure: { error: unknown } | null = null;
  try {
    removeSources(computation);
  } catch (error) {
    failure = { error };
  }
  computation.state = computation.isDerived ? ComputationState.STALE : ComputationState.EXECUTED;
  computation.forward = false;
  if (computation.owned !== null) {
    const releaseFailure = releaseOwned(computation, "is disposed");
    failure ||= releaseFailure;
  }
  if (failure) {
    throw failure.error;
  }
}

export function disposeOwned(computation: ComputationAtom) {
  const owned = computation.owned;
  if (!owned) {
    return;
  }
  computation.owned = null;
  let failure: { error: unknown } | null = null;
  for (const dispose of owned) {
    try {
      dispose();
    } catch (error) {
      failure ||= { error };
    }
  }
  if (failure) {
    throw failure.error;
  }
}

function markDownstream(computation: ComputationAtom) {
  const stack = graphWalk;
  if (computation.forward) {
    forwardThrough(computation);
  }
  stack.push(computation);
  let current: ComputationAtom | undefined;
  while ((current = stack.pop())) {
    for (let link = current.subs; link !== undefined; link = link.nextSub) {
      const observer = link.sub;
      if (observer.isDerived && observer.subs === undefined) {
        queueDisposal(observer);
      }
      if (link.version !== observer.version) {
        continue;
      }
      const state = observer.state;
      if (state !== ComputationState.EXECUTED) {
        if (observer.forward) {
          forwardThrough(observer);
          stack.push(observer);
        } else if (state === ComputationState.RUNNING) {
          invalidatedWhileRunning(observer);
          observer.state = observer.notifiesWithoutRecompute
            ? ComputationState.STALE
            : ComputationState.PENDING;
        }
        continue;
      }
      observer.state = observer.notifiesWithoutRecompute
        ? ComputationState.STALE
        : ComputationState.PENDING;
      if (observer.isDerived) {
        stack.push(observer);
      } else if (observer.immediate) {
        immediateObservers.push(observer);
      } else {
        queueEffect(observer);
      }
    }
  }
}

export function untrack<T>(fn: (...args: any[]) => T): T {
  const previousComputation = currentComputation;
  const previousObserver = currentObserver;
  if (previousComputation === undefined && previousObserver === undefined) {
    return fn();
  }
  const previousOwner = currentOwner;
  currentOwner = previousComputation ?? previousOwner;
  currentComputation = currentObserver = undefined;
  try {
    return fn();
  } finally {
    currentComputation = previousComputation;
    currentObserver = previousObserver;
    currentOwner = previousOwner;
  }
}

export function runUnowned<T>(fn: () => T): T;
export function runUnowned<A, T>(fn: (arg: A) => T, arg: A): T;
export function runUnowned<A, T>(fn: (arg: A) => T, arg?: A): T {
  const previousComputation = currentComputation;
  const previousObserver = currentObserver;
  const previousOwner = currentOwner;
  currentComputation = currentObserver = currentOwner = undefined;
  try {
    return arguments.length === 1 ? (fn as () => T)() : fn(arg as A);
  } finally {
    currentComputation = previousComputation;
    currentObserver = previousObserver;
    currentOwner = previousOwner;
  }
}

function observerNames(atom: Atom): string[] {
  const names: string[] = [];
  for (let link = atom.subs; link !== undefined; link = link.nextSub) {
    names.push(link.sub.name || "?");
  }
  return names;
}
