import { Plugin, signal, proxy, plugin } from "@odoo/owl";
import { StorePlugin, evalFunctionInWindow } from "./store";

const MAX_EVENTS = 20000;
const DEFAULT_CHANNELS = ["scheduler", "fiber", "lifecycle", "error"];

export class TimelinePlugin extends Plugin {
  events = signal(proxy([]));
  recording = signal(false);
  channels = signal(null);
  selected = signal(proxy(new Set(DEFAULT_CHANNELS)));
  filter = signal("");

  setup() {
    this._store = plugin(StorePlugin);
  }

  async loadChannels() {
    const channels = await evalFunctionInWindow("getDebugChannels", [], this._store.activeFrame());
    this.channels.set(channels ?? null);
  }

  toggleChannel(channel) {
    const selected = this.selected();
    if (selected.has(channel)) {
      selected.delete(channel);
    } else {
      selected.add(channel);
    }
  }

  async stop() {
    if (this.recording()) {
      this.recording.set(false);
      await evalFunctionInWindow("stopTimeline", [], this._store.activeFrame());
    }
  }

  async toggleRecording() {
    if (this.recording()) {
      await this.stop();
    } else {
      const started = await evalFunctionInWindow(
        "startTimeline",
        [[...this.selected()]],
        this._store.activeFrame()
      );
      this.recording.set(Boolean(started));
    }
  }

  clear() {
    this.events.set(proxy([]));
  }

  load(batch) {
    if (!Array.isArray(batch)) {
      return;
    }
    const events = this.events();
    for (const event of batch.slice(-MAX_EVENTS)) {
      events.push(event);
    }
    if (events.length > MAX_EVENTS) {
      events.splice(0, events.length - MAX_EVENTS);
    }
  }

  visibleEvents() {
    const filter = this.filter().toLowerCase();
    const events = this.events();
    return filter
      ? events.filter((event) => `${event.channel} ${event.message}`.toLowerCase().includes(filter))
      : events;
  }
}
