// WestPlay Bilibili Engine: Main router for the blank-document native MSE/HLS player.
(() => {
  if (!location.hostname.includes("bilibili.com") || window.top !== window)
    return;

  const ns = window.__wpBili;
  if (!ns) return;
  const { post } = ns;

  const player = ns.createMseController();

  const handleHost = (cmd) => {
    if (!cmd || typeof cmd !== "object") return;
    const { action } = cmd;

    if (action === "start") {
      ns.resetNavBackoff?.();
      void ns.checkStatus?.(true);
      return;
    }
    if (action === "ask") {
      void ns.handleAsk?.(cmd.id, cmd.question);
      return;
    }
    player.handleCommand(cmd);
  };

  window.westplayBilibiliCommand = handleHost;
  window.chrome?.webview?.addEventListener("message", (event) => {
    try {
      const data = event.data;
      handleHost(typeof data === "string" ? JSON.parse(data) : data);
    } catch (err) {
      ns.diag?.(`IPC parse error: ${err?.message || err}`);
    }
  });

  // Notify Rust Outbox that this document is ready to receive commands & preferences
  post({ type: "ready" });
  void ns.checkStatus?.(true);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) void ns.checkStatus?.(false);
  });
})();
