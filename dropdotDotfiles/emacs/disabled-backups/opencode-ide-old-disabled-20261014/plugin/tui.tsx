// SPDX-License-Identifier: GPL-3.0-or-later
import {createSignal, onCleanup} from "solid-js";
import {Bridge} from "./bridge.js";

export default {
  id: "emacs.ide.tui",
  setup(ctx) {
    const bridge = new Bridge(ctx.options);
    return ctx.ui.slot({
      append: "prompt.footer.file",
      render() {
        const [label, setLabel] = createSignal("Emacs IDE");
        let busy = false, stopped = false;
        const poll = async () => {
          if (busy || stopped) return;
          busy = true;
          try {
            const route = ctx.ui.router.current();
            const state = await bridge.call("state");
            if (route.type === "session" && route.sessionID !== state.nativeID) {
              await bridge.call("native", "POST", {id: route.sessionID});
            }
            const context = state.context;
            setLabel(context?.filePath
              ? context.text
                ? `⧉ ${context.selection.end.line - context.selection.start.line + 1} lines selected in Emacs`
                : `⧉ In ${ctx.ui.format.path(context.filePath)} (Emacs)`
              : "Emacs IDE");
          } catch { setLabel("Emacs IDE disconnected"); }
          finally { busy = false; }
        };
        void poll();
        const timer = setInterval(poll, 250);
        onCleanup(() => {stopped = true; clearInterval(timer);});
        return <text fg={ctx.theme.text.muted}>{label()}</text>;
      },
    });
  },
};
