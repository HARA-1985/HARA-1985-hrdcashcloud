export const IDLE_LIMIT_MS = 5 * 60 * 60 * 1000;

// 時刻だけを保存する。トークン自動更新、画面の再読込、タブの復帰は操作に含めない。
export function idleClock(key: string, read: (k: string) => string | null, write: (k: string, value: string) => void, now = Date.now) {
  let last = 0;
  function latest(time: number) {
    const stored = Number(read(key));
    if (stored > last && stored <= time) last = stored;
    if (!last || last > time) { last = time; write(key, String(time)); }
  }
  latest(now());
  return (activity: boolean) => {
    const time = now();
    latest(time);
    if (time - last >= IDLE_LIMIT_MS) return 0;
    if (activity) {
      last = time;
      write(key, String(last));
    }
    return IDLE_LIMIT_MS - (time - last);
  };
}

export function watchIdle(key: string, onExpire: () => void) {
  const clock = idleClock(key + ".last",
    k => { try { return localStorage.getItem(k); } catch { return null; } },
    (k, v) => { try { localStorage.setItem(k, v); } catch { /* このタブ内で計測 */ } });
  let timer: ReturnType<typeof setTimeout> | undefined, expired = false;
  function check() {
    clearTimeout(timer);
    if (expired) return;
    const ms = clock(false);
    if (!ms) { expired = true; onExpire(); }
    else timer = setTimeout(check, ms);
  }
  let lastMove = 0;
  function touch(e: Event) {
    if (expired || !e.isTrusted) return;
    if (e.type === "pointermove" || e.type === "wheel") {
      const now = Date.now();
      if (now - lastMove < 1000) return;
      lastMove = now;
    }
    if (!clock(true)) {
      e.stopImmediatePropagation();
      check();
    }
  }
  const activity = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart", "input", "click"];
  const resume = ["focus", "pageshow"];
  activity.forEach(name => window.addEventListener(name, touch, { passive: true, capture: true }));
  resume.forEach(name => window.addEventListener(name, check));
  document.addEventListener("visibilitychange", check);
  check();
  return () => {
    clearTimeout(timer);
    activity.forEach(name => window.removeEventListener(name, touch, true));
    resume.forEach(name => window.removeEventListener(name, check));
    document.removeEventListener("visibilitychange", check);
  };
}
