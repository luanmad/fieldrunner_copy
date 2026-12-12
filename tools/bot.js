window.__bot = function (diffKey, maxSteps, startWave) {
  localStorage.clear();
  newGame('grasslands', diffKey, 'classic');
  G.started = true; G.phase = 'prep'; G.prep = 4; G.paused = false; G.speed = 1;
  const pathPts = () => {
    const p = findPath(G.entrances[0].c, G.entrances[0].r, GATE.c, GATE.r);
    return p || [];
  };
  const cand = () => {
    const pts = pathPts();
    const set = new Set();
    const out = [];
    for (let c = 0; c < COLS; c++) for (let r = 0; r < ROWS; r++) {
      if (blocked[idx(c, r)]) continue;
      if (towerAt(c, r)) continue;
      if (reserved(c, r)) continue;
      let near = 1e9, mid = 1e9;
      for (const p of pts) {
        const d = Math.hypot((c + .5) * TILE - p.x, (r + .5) * TILE - p.y);
        if (d < near) near = d;
        const m = Math.hypot(p.x - W * .55, p.y - H * .5);
        if (m < mid) mid = m;
      }
      if (near > TILE * 1.15) continue;
      out.push({ c, r, score: (near < TILE * .9 ? 0 : 40) + mid * 0.02 });
    }
    out.sort((a, b) => a.score - b.score);
    return out;
  };
  const order = ['missile', 'tesla', 'gatling', 'frost', 'flame', 'mortar', 'goo', 'laser'];
  let guard = 0;
  const decide = () => {
    // 建塔
    for (let k = 0; k < 3; k++) {
      const list = cand();
      if (!list.length) break;
      let placedNow = false;
      for (const key of order) {
        const def = TOWERS[key];
        if (G.money < def.cost + 30) continue;
        while (list.length) {
          const t = list.shift();
          const before = G.towers.length;
          G.placing = key;
          tryPlace(t.c, t.r);
          G.placing = null;
          if (G.towers.length > before) { placedNow = true; break; }
        }
        if (placedNow) break;
      }
      if (G.money < 40) break;
    }
    // 升级 / 进化
    if (G.money > 220 && G.towers.length) {
      const low = G.towers.filter(t => t.level < 3).sort((a, b) => a.level - b.level)[0];
      if (low) { upgradeTower(low); }
      else {
        const t3 = G.towers.find(t => t.level === 3 && !t.branch);
        if (t3 && t3.key && BRANCHES[t3.key]) {
          const bk = Object.keys(BRANCHES[t3.key])[0];
          if (G.money >= BRANCHES[t3.key][bk].cost) evolveTower(t3, bk);
        }
      }
    }
    // 技能
    if (G.enemies.length >= 6 && !G.skillCd.freeze && G.money > 300) castFreeze();
    if (G.enemies.length >= 8 && !G.skillCd.air && G.money > 400) {
      const e = G.enemies.find(x => !x.air) || G.enemies[0];
      if (e) castAirstrike({ x: e.x, y: e.y });
    }
    if (G.phase === 'prep' && G.prep > 5) G.prep = 5;
  };
  if (startWave) { G.wave = startWave; G.money = 9000; for (let i = 0; i < 160; i++) decide(); }
  let steps = 0;
  while (steps < maxSteps) {
    if (G.over) break;
    if (steps % 45 === 0) decide();
    step(1 / 60);
    steps++;
    guard++;
  }
  return { over: G.over, wave: G.wave, lives: G.lives, money: G.money, towers: G.towers.length, score: G.score, leaks: G.stat.leaks, time: Math.round(G.time) };
};
