import { debug, debugLog, OwlError } from "@odoo/owl-core";
import { fibersInError } from "./error_handling";
import { APPLIED_TO_DOM, Fiber, FiberPhase, renderMergedAlone, RootFiber } from "./fibers";
import { STATUS } from "../status";

function captureAnimationFrame(): Window["requestAnimationFrame"] {
  return typeof window === "undefined"
    ? (undefined as any)
    : window.requestAnimationFrame.bind(window);
}

const requestAnimationFrame = /* @__PURE__ */ captureAnimationFrame();

function captureTimeout(): typeof globalThis.setTimeout {
  return globalThis.setTimeout.bind(globalThis);
}

// captured when the module is evaluated, as requestAnimationFrame is, before
// a test framework can mock the timers and hold the recycle count reset back
const timeout = /* @__PURE__ */ captureTimeout();

const delayedIn = new WeakMap<Fiber, Scheduler>();

export function forgetDelayed(fiber: Fiber) {
  const holder = delayedIn.get(fiber);
  if (holder) {
    delayedIn.delete(fiber);
    const delayed = holder.delayedRenders;
    const i = delayed.indexOf(fiber);
    if (i >= 0) {
      delayed.splice(i, 1);
    }
  }
}

export class Scheduler {
  static requestAnimationFrame = requestAnimationFrame;
  static active: Set<Scheduler> = new Set();
  tasks: Set<RootFiber> = new Set();
  requestAnimationFrame: Window["requestAnimationFrame"];
  frame: number = 0;
  delayedRenders: Fiber[] = [];
  processing = false;
  recycled: Fiber[] = [];
  resetPending = false;

  constructor() {
    this.requestAnimationFrame = Scheduler.requestAnimationFrame;
  }

  addFiber(fiber: Fiber) {
    if (debug.scheduler) {
      debugLog(
        "scheduler",
        `schedule ${fiber.root!.node.componentName}, ${this.tasks.size + 1} task(s)`
      );
    }
    this.tasks.add(fiber.root!);
    Scheduler.active.add(this);
  }

  delay(fiber: Fiber) {
    this.delayedRenders.push(fiber);
    delayedIn.set(fiber, this);
  }

  // A render loop recycles a fiber from microtasks only, so the timeout set
  // here cannot run while it spins. Renders coming from separate tasks while
  // no frame commits (a hidden tab runs timers but no animation frame) let it
  // run in between, and it resets the count of a fiber whose pass is rendered.
  trackRecycle(fiber: Fiber) {
    if (fiber.renderState >> 1 === 1) {
      this.recycled.push(fiber);
    }
    if (!this.resetPending) {
      this.resetPending = true;
      timeout(() => this.resetRecycleCounts());
    }
  }

  // A pass still waiting on a render (an onWillStart) keeps its count: a loop
  // going through async code keeps its pass unrendered.
  resetRecycleCounts() {
    this.resetPending = false;
    const waiting: Fiber[] = [];
    let reset = 0;
    for (const fiber of this.recycled) {
      if (fiber.node.fiber !== fiber) {
        continue;
      }
      if (fiber.root!.counter === 0) {
        fiber.renderState &= APPLIED_TO_DOM;
        reset++;
      } else {
        waiting.push(fiber);
      }
    }
    this.recycled = waiting;
    if (reset && debug.scheduler) {
      debugLog(
        "scheduler",
        `reset the recycle count of ${reset} rendered fiber(s) waiting for a frame`
      );
    }
  }

  forget(fiber: Fiber, why: string) {
    forgetDelayed(fiber);
    if (fiber.root === fiber && this.tasks.delete(fiber as RootFiber)) {
      if (debug.scheduler) {
        debugLog("scheduler", `drop ${fiber.node.componentName}: ${why}`);
      }
      if (!this.tasks.size && !this.processing) {
        Scheduler.active.delete(this);
      }
    }
  }

  flush() {
    if (this.delayedRenders.length) {
      let renders = this.delayedRenders;
      this.delayedRenders = [];
      if (debug.scheduler) {
        debugLog(
          "scheduler",
          `resume ${renders.length} delayed render(s)`,
          renders.map((f) => f.node.componentName)
        );
      }
      for (let f of renders) {
        delayedIn.delete(f);
        if (f.root && f.node.fiber === f) {
          f.render();
        }
      }
    }
    this.requestFrame();
  }

  requestFrame() {
    if (this.frame === 0) {
      this.frame = this.requestAnimationFrame(() => this.processTasks());
    }
  }

  private dropFailed(fiber: RootFiber) {
    if (debug.scheduler) {
      debugLog("scheduler", `drop ${fiber.node.componentName}: failed`);
    }
    this.tasks.delete(fiber);
    if (fiber.merged) {
      renderMergedAlone(fiber);
    }
  }

  processTasks() {
    if (this.processing) {
      return;
    }
    this.processing = true;
    try {
      this.frame = 0;
      let failed = false;
      if (debug.scheduler) {
        debugLog("scheduler", `frame, ${this.tasks.size} task(s)`);
      }
      for (let fiber of this.tasks) {
        // A task is a root fiber, forgotten before it stops being one (makeChildFiber).
        if (debug.invariant) {
          if (fiber.root !== fiber) {
            throw new OwlError(
              `invariant: a task of ${fiber.node.componentName} is not a root fiber`
            );
          }
          if (fiber.node.fiber === fiber) {
            checkPassCounter(fiber);
          }
        }
        if (fiber.node.fiber !== fiber) {
          if (debug.scheduler) {
            debugLog("scheduler", `drop ${fiber.node.componentName}: superseded`);
          }
          this.tasks.delete(fiber);
          continue;
        }
        if (fibersInError.has(fiber)) {
          this.dropFailed(fiber);
          failed = true;
          continue;
        }
        if (fiber.counter === 0) {
          fiber.complete();
          if (fiber.renderState & APPLIED_TO_DOM) {
            this.tasks.delete(fiber);
          } else if (fibersInError.has(fiber)) {
            this.dropFailed(fiber);
            failed = true;
          }
        } else if (debug.scheduler) {
          debugLog(
            "scheduler",
            `wait ${fiber.node.componentName}: ${fiber.counter} render(s) pending`
          );
        }
      }
      if (failed) {
        this.flush();
      }
      if (!this.tasks.size) {
        Scheduler.active.delete(this);
      }
      if (debug.invariant) {
        this.checkTasks();
      }
    } finally {
      this.processing = false;
    }
  }

  private checkTasks() {
    for (const task of this.tasks) {
      if (task.node.status >= STATUS.DESTROYED || task.node.fiber !== task || task.root !== task) {
        throw new OwlError(
          `invariant: a frame kept a task of ${task.node.componentName} that is not its live pass`
        );
      }
    }
    if (this.tasks.size && !Scheduler.active.has(this)) {
      throw new OwlError("invariant: a scheduler holding tasks is not active");
    }
  }
}

// A pass's counter is the number of its live fibers not rendered yet.
function checkPassCounter(root: RootFiber) {
  let unrendered = 0;
  const stack: Fiber[] = [root];
  for (let fiber = stack.pop(); fiber; fiber = stack.pop()) {
    if (fiber.root === root && fiber.node.fiber === fiber && fiber.phase !== FiberPhase.RENDERED) {
      unrendered++;
    }
    stack.push(...fiber.children);
  }
  if (unrendered !== root.counter) {
    throw new OwlError(
      `invariant: ${root.node.componentName}'s pass counts ${root.counter} render(s) pending, its tree ${unrendered}`
    );
  }
}
