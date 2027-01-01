(() => {
  const CONFIG = {
    // ===== EDIT THESE =====
    isPrivate: false,      // true = only private, false = only public, null = don't check
    has90Projects: true,   // true = at least minProjects, false = below it, null = don't check
    minProjects: 90,       // the project cutoff
    dryRun: true,          // true = only list matches, false = actually click Follow

    // ===== Timing and safety (from the original script) =====
    followDelayMs: 40,     // gap between follows
    verifyWaitMs: 80,      // wait before checking a follow registered
    maxFollows: 100000,    // safety cap for the run
    maxFailuresInARow: 3,  // stop if follows keep failing (likely rate-limited)
  };

  const FOLLOW_SELECTOR = 'button.follow-btn';
  let running = true, busy = false, followed = 0, failures = 0;
  const attempted = new WeakSet();
  const verdicts = new WeakMap(); // button -> true (eligible) / false (skip), checked once
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  // ---------- Status bar ----------
  const bar = document.createElement('div');
  bar.style.cssText = 'position:fixed;top:0;left:0;right:0;height:40px;z-index:2147483647;background:#1F78D1;color:#fff;font:14px sans-serif;display:flex;align-items:center;justify-content:space-between;padding:0 12px;box-sizing:border-box;';
  const label = document.createElement('span');
  const stopBtn = document.createElement('button');
  stopBtn.textContent = 'Stop';
  stopBtn.style.cssText = 'background:#fff;color:#1F78D1;border:0;padding:4px 12px;border-radius:4px;cursor:pointer;';
  bar.append(label, stopBtn);
  document.body.append(bar);
  const status = (msg) => { label.textContent = msg; console.log(msg); };

  // ---------- Follow logic ----------
  // Unfollowed "+" button: <button class="follow-btn ... follow" title="Follow"><i class="ss-plus">
  const isFollowBtn = (el) =>
    el && el.isConnected && !el.disabled &&
    el.matches(FOLLOW_SELECTOR) &&
    el.classList.contains('follow') &&
    !el.classList.contains('following') &&
    !el.classList.contains('unfollow') &&
    (el.getAttribute('title') || el.getAttribute('data-original-title') || 'Follow') === 'Follow' &&
    !!el.querySelector('.ss-plus');

  // ---------- Card lookup ----------
  // The card is the biggest ancestor of a "+" button that contains only that one button.
  // Learned once from the first button, then reused for every button.
  let cardDepth = null;
  function learnCardDepth() {
    const btns = document.querySelectorAll(FOLLOW_SELECTOR);
    if (btns.length < 2) return;
    let node = btns[0], depth = 0;
    while (node.parentElement && node.parentElement !== document.body &&
           node.parentElement.querySelectorAll(FOLLOW_SELECTOR).length === 1) {
      node = node.parentElement; depth++;
    }
    let n2 = btns[1];
    for (let i = 0; i < depth && n2; i++) n2 = n2.parentElement;
    if (n2 && n2 !== node && n2.querySelectorAll(FOLLOW_SELECTOR).length === 1) cardDepth = depth;
  }
  const cardFor = (btn) => {
    if (cardDepth === null) return null;
    let n = btn;
    for (let i = 0; i < cardDepth && n; i++) n = n.parentElement;
    return n;
  };

  const nameFor = (btn) => {
    const card = cardFor(btn);
    const a = card && card.querySelector('a[href*="devpost.com/"]:not([href*="participants"])');
    return a ? a.href : '(unknown)';
  };

  // ---------- The filter: returns true if this person passes both checks ----------
  function isEligible(btn) {
    if (verdicts.has(btn)) return verdicts.get(btn);
    const card = cardFor(btn);
    const text = card ? card.textContent.replace(/\s+/g, ' ') : '';
    let ok = !!card;

    // Feature 1: private or public
    const isPrivate = /private user/i.test(text);
    if (CONFIG.isPrivate !== null && isPrivate !== CONFIG.isPrivate) ok = false;

    // Feature 2: 90+ projects
    if (CONFIG.has90Projects !== null) {
      const m = text.match(/(\d[\d,]*)\s*projects?\b/i);
      const count = m ? parseInt(m[1].replace(/,/g, ''), 10) : null;
      if (count === null || (count >= CONFIG.minProjects) !== CONFIG.has90Projects) ok = false;
    }

    verdicts.set(btn, ok);
    return ok;
  }

  const findButtons = () =>
    [...document.querySelectorAll(FOLLOW_SELECTOR)]
      .filter((b) => !attempted.has(b) && isFollowBtn(b) && isEligible(b));

  function realClick(el) {
    const o = { bubbles: true, cancelable: true, view: window };
    el.dispatchEvent(new PointerEvent('pointerdown', o));
    el.dispatchEvent(new MouseEvent('mousedown', o));
    el.dispatchEvent(new PointerEvent('pointerup', o));
    el.dispatchEvent(new MouseEvent('mouseup', o));
    el.dispatchEvent(new MouseEvent('click', o));
  }

  async function followAll() {
    if (CONFIG.dryRun) { console.log('Matches:', findButtons().map(nameFor)); return; }
    if (busy || !running) return;
    busy = true;
    let buttons = findButtons();
    while (running && buttons.length) {
      let remaining = buttons.length;
      for (const btn of buttons) {
        if (!running) break;
        if (followed >= CONFIG.maxFollows) { finish('Reached maxFollows cap'); break; }
        attempted.add(btn);
        remaining--;
        if (!isFollowBtn(btn)) continue;

        const wrapper = btn.parentElement;
        const who = nameFor(btn);
        btn.scrollIntoView({ block: 'center' });
        realClick(btn);
        await sleep(CONFIG.verifyWaitMs);

        const after = (wrapper && wrapper.isConnected && wrapper.querySelector(FOLLOW_SELECTOR)) || btn;
        if (!isFollowBtn(after)) {
          followed++; failures = 0;
          status(`✅ Followed ${followed} — ${remaining} left (${who})`);
        } else {
          failures++;
          console.warn('⚠️ Follow did not register for', who, after.outerHTML);
          if (failures >= CONFIG.maxFailuresInARow) {
            finish(`${failures} follows in a row failed — probably rate-limited. Wait, then run it again`);
            break;
          }
        }
        await sleep(CONFIG.followDelayMs);
      }
      buttons = findButtons(); // pick up anything that appeared meanwhile
    }
    busy = false;
    if (running && !findButtons().length) finish('Everyone eligible on the page is followed');
  }

  // DOM watcher: only reacts when new "+" buttons are added
  const observer = new MutationObserver((mutations) => {
    if (!running || busy) return;
    for (const m of mutations) for (const n of m.addedNodes) {
      if (n.nodeType === 1 && (n.matches(FOLLOW_SELECTOR) || n.querySelector(FOLLOW_SELECTOR))) {
        followAll();
        return;
      }
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });

  function finish(msg) {
    if (!running) return;
    running = false;
    observer.disconnect();
    status(`🛑 ${msg} — Followed ${followed}.`);
    stopBtn.textContent = 'Close';
    stopBtn.onclick = () => bar.remove();
  }
  window.stopAutoFollow = () => finish('Stopped manually');
  stopBtn.onclick = () => window.stopAutoFollow();

  learnCardDepth();
  if (cardDepth === null) {
    status('❌ Could not detect the participant card layout, so the cards can\'t be read. Nothing was followed.');
    stopBtn.textContent = 'Close';
    stopBtn.onclick = () => bar.remove();
    running = false;
    observer.disconnect();
    return;
  }

  const total = document.querySelectorAll(FOLLOW_SELECTOR).length;
  const eligible = findButtons().length;
  status(`👀 ${total} participants — ${eligible} match your filters${CONFIG.dryRun ? ' (dry run: see the console for the list)' : ' — starting…'}`);
  followAll();
})();