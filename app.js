(function () {
  'use strict';

  const DATA = window.CHARACTER_DATA;
  const STORAGE_KEY = 'ecaflip_echo_knight_state_v1';
  const tg = window.Telegram && window.Telegram.WebApp ? window.Telegram.WebApp : null;

  function createDefaultState() {
    return {
      updatedAt: 0,
      hp: DATA.basics.baseMaxHp,
      tempHp: 0,
      maxHpMod: 0,
      shieldEquipped: true,
      echoActive: false,
      inspiration: false,
      exhaustion: 0,
      deathSaves: { successes: 0, failures: 0 },
      hitDice: { d10: DATA.hitDice.d10.max, d8: DATA.hitDice.d8.max },
      resources: {
        secondWind: DATA.resources.secondWind.max,
        actionSurge: DATA.resources.actionSurge.max,
        trickPoints: DATA.resources.trickPoints.max,
        unleashIncarnation: DATA.resources.unleashIncarnation.max,
        neverTellOdds: DATA.resources.neverTellOdds.max,
        sprayOfCards: DATA.resources.sprayOfCards.max,
        oracleDivination: DATA.resources.oracleDivination.max,
      },
      oraclePortent: null,
      oraclePortentUsed: false,
      oracleRepeatCount: 0,
      lastOddsRoll: null,
      lastCoinFlip: null,
      wonderDeclared: 1,
      wonderDrawnCount: 0,
      lastWonderCardId: null,
      conditions: [],
      customBuffs: [],
      coins: { ...DATA.basics.startingCoins },
      turnFlags: { actionSurgeUsed: false, overloadUsed: false },
      log: [],
    };
  }

  let state = createDefaultState();
  let toastTimer = null;
  let cloudSaveTimer = null;
  let serverSaveTimer = null;

  const $ = (id) => document.getElementById(id);

  function fmtSigned(n) {
    return n >= 0 ? `+${n}` : `${n}`;
  }

  function rollDie(sides) {
    return Math.floor(Math.random() * sides) + 1;
  }

  function rollDice(count, sides) {
    const rolls = [];
    for (let i = 0; i < count; i += 1) rolls.push(rollDie(sides));
    const sum = rolls.reduce((a, b) => a + b, 0);
    return { rolls, sum };
  }

  function haptic(type, style) {
    try {
      if (!tg || !tg.HapticFeedback) return;
      if (type === 'impact') tg.HapticFeedback.impactOccurred(style || 'light');
      else if (type === 'notify') tg.HapticFeedback.notificationOccurred(style || 'success');
      else tg.HapticFeedback.selectionChanged();
    } catch {}
  }

  function effectiveMaxHp() {
    return Math.max(10, DATA.basics.baseMaxHp + (Number(state.maxHpMod) || 0));
  }

  function hasBuff(substr) {
    const q = substr.toLowerCase();
    return state.customBuffs.some((b) => b.label.toLowerCase().includes(q));
  }

  function addLog(text) {
    const now = new Date();
    const hh = String(now.getHours()).padStart(2, '0');
    const mm = String(now.getMinutes()).padStart(2, '0');
    state.log.unshift({ time: `${hh}:${mm}`, text });
    if (state.log.length > 30) state.log.length = 30;
  }

  function showRollToast(title, detail, total, tone) {
    const toast = $('rollToast');
    const totalEl = $('rollToastTotal');
    $('rollToastTitle').textContent = title;
    $('rollToastDetail').textContent = detail;
    totalEl.textContent = String(total);
    totalEl.className = 'roll-toast-total' + (tone ? ` ${tone}` : '');
    toast.classList.remove('hidden');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toast.classList.add('hidden'), 4200);
  }

  function mergeLoadedState(raw) {
    if (!raw || typeof raw !== 'object') return createDefaultState();
    const def = createDefaultState();
    return {
      ...def,
      ...raw,
      deathSaves: { ...def.deathSaves, ...(raw.deathSaves || {}) },
      hitDice: { ...def.hitDice, ...(raw.hitDice || {}) },
      resources: { ...def.resources, ...(raw.resources || {}) },
      coins: { ...def.coins, ...(raw.coins || {}) },
      turnFlags: { ...def.turnFlags, ...(raw.turnFlags || {}) },
      conditions: Array.isArray(raw.conditions) ? raw.conditions : [],
      customBuffs: Array.isArray(raw.customBuffs) ? raw.customBuffs : [],
      log: Array.isArray(raw.log) ? raw.log : [],
    };
  }

  function isLocalApiAvailable() {
    return (
      location.protocol.startsWith('http') &&
      (location.hostname === '127.0.0.1' ||
        location.hostname === 'localhost' ||
        location.hostname.endsWith('.trycloudflare.com'))
    );
  }

  function buildCloudPayload() {
    let serialized = JSON.stringify(state);
    if (serialized.length <= 4000) return serialized;
    serialized = JSON.stringify({ ...state, log: state.log.slice(0, 8) });
    if (serialized.length <= 4000) return serialized;
    return JSON.stringify({ ...state, log: [] });
  }

  function persistState() {
    state.updatedAt = Date.now();
    const serialized = JSON.stringify(state);
    try {
      localStorage.setItem(STORAGE_KEY, serialized);
    } catch {}

    if (tg && tg.CloudStorage) {
      clearTimeout(cloudSaveTimer);
      cloudSaveTimer = setTimeout(() => {
        try {
          const cloudSerialized = buildCloudPayload();
          if (cloudSerialized.length <= 4096) {
            tg.CloudStorage.setItem(STORAGE_KEY, cloudSerialized, () => {});
          }
        } catch {}
      }, 350);
    }

    if (isLocalApiAvailable()) {
      clearTimeout(serverSaveTimer);
      serverSaveTimer = setTimeout(() => {
        const userId = tg && tg.initDataUnsafe && tg.initDataUnsafe.user
          ? String(tg.initDataUnsafe.user.id)
          : 'default';
        fetch(`/api/state?userId=${encodeURIComponent(userId)}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: serialized,
        }).catch(() => {});
      }, 450);
    }
  }

  function commit(logMessage) {
    if (logMessage) addLog(logMessage);
    persistState();
    render();
  }

  function loadInitialState() {
    try {
      const localRaw = localStorage.getItem(STORAGE_KEY);
      if (localRaw) state = mergeLoadedState(JSON.parse(localRaw));
    } catch {}

    if (tg && tg.CloudStorage) {
      try {
        tg.CloudStorage.getItem(STORAGE_KEY, (err, value) => {
          if (!err && value) {
            try {
              const cloudParsed = JSON.parse(value);
              if ((cloudParsed.updatedAt || 0) > (state.updatedAt || 0)) {
                state = mergeLoadedState(cloudParsed);
                localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
                render();
              }
            } catch {}
          }
        });
      } catch {}
    }

    if (isLocalApiAvailable()) {
      const userId = tg && tg.initDataUnsafe && tg.initDataUnsafe.user
        ? String(tg.initDataUnsafe.user.id)
        : 'default';
      fetch(`/api/state?userId=${encodeURIComponent(userId)}`)
        .then((res) => (res.ok ? res.json() : null))
        .then((data) => {
          if (data && data.state && (data.state.updatedAt || 0) > (state.updatedAt || 0)) {
            state = mergeLoadedState(data.state);
            try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch {}
            render();
          }
        })
        .catch(() => {});
    }
  }

  // -------------------------------------------------------------------------
  // Combat & Resource Actions
  // -------------------------------------------------------------------------
  function applyDamage(amount) {
    const dmg = Math.max(0, Math.floor(amount));
    if (!dmg) return;
    let remaining = dmg;
    let absorbed = 0;

    if (state.tempHp > 0) {
      absorbed = Math.min(state.tempHp, remaining);
      state.tempHp -= absorbed;
      remaining -= absorbed;
    }

    state.hp = Math.max(0, state.hp - remaining);

    if (state.hp === 0 && hasBuff('Судьба')) {
      state.hp = 1;
      state.customBuffs = state.customBuffs.filter((b) => !b.label.includes('Судьба'));
      haptic('notify', 'warning');
      showRollToast('Туз♥ Судьба сработал!', 'Вместо падения в 0 хитов остаётся 1 хит.', '1 ХП', 'crit');
      commit(`Урон ${dmg} (погл. врем. ${absorbed}) → Туз♥ Судьба спас на 1 ХП`);
      return;
    }

    haptic('impact', remaining > 0 ? 'medium' : 'light');
    if (state.hp === 0) {
      haptic('notify', 'error');
    }
    commit(`Получено урона: ${dmg}${absorbed ? ` (${absorbed} в врем.)` : ''} → ${state.hp}/${effectiveMaxHp()} ХП`);
  }

  function applyHeal(amount) {
    const heal = Math.max(0, Math.floor(amount));
    if (!heal) return;
    const maxHp = effectiveMaxHp();
    const prev = state.hp;
    state.hp = Math.min(maxHp, state.hp + heal);
    if (state.hp > 0) {
      state.deathSaves.successes = 0;
      state.deathSaves.failures = 0;
    }
    haptic('notify', 'success');
    commit(`Лечение +${heal} ХП (${prev} → ${state.hp}/${maxHp})`);
  }

  function applyTempHp(amount) {
    const val = Math.max(0, Math.floor(amount));
    if (!val) return;
    state.tempHp = Math.max(state.tempHp, val);
    haptic('impact', 'light');
    commit(`Временные хиты: ${state.tempHp}`);
  }

  function spendTrickPoints(cost, label) {
    if (state.resources.trickPoints < cost) {
      showRollToast('Недостаточно очков трюков', `Нужно ${cost}, осталось ${state.resources.trickPoints}`, '0', 'fumble');
      haptic('notify', 'error');
      return false;
    }
    state.resources.trickPoints -= cost;
    haptic('impact', 'light');
    commit(`Трюк «${label}» (−${cost} очка, осталось ${state.resources.trickPoints}/4)`);
    return true;
  }

  function spendHitDie(dieKey, forOddsRecharge) {
    if (state.hitDice[dieKey] <= 0) {
      showRollToast('Нет костей хитов', `Кости ${dieKey.toUpperCase()} закончились`, '0', 'fumble');
      haptic('notify', 'error');
      return;
    }
    state.hitDice[dieKey] -= 1;
    if (forOddsRecharge) {
      state.resources.neverTellOdds = 1;
      haptic('notify', 'success');
      commit(`Потрачена КХ (${dieKey === 'd10' ? 'к10' : 'к8'}) для перезарядки «Шансов»`);
      return;
    }
    const sides = dieKey === 'd10' ? 10 : 8;
    const r = rollDie(sides);
    const heal = Math.max(1, r + 2);
    const maxHp = effectiveMaxHp();
    state.hp = Math.min(maxHp, state.hp + heal);
    showRollToast(`Кость хитов к${sides}+2`, `Бросок ${r} + 2 (ТЕЛ)`, `+${heal}`, 'crit');
    haptic('notify', 'success');
    commit(`Кость хитов к${sides}: ${r}+2 = +${heal} ХП → ${state.hp}/${maxHp}`);
  }

  function rollD20Check(title, bonus) {
    const r = rollDie(20);
    const total = r + bonus;
    const tone = r === 20 ? 'crit' : r === 1 ? 'fumble' : '';
    showRollToast(title, `к20(${r}) ${fmtSigned(bonus)}`, total, tone);
    haptic('impact', r === 20 || r === 1 ? 'heavy' : 'light');
    addLog(`${title}: к20(${r})${fmtSigned(bonus)} = ${total}`);
    persistState();
    renderLog();
  }

  function executeOddsCard(forcedFace) {
    if (state.resources.neverTellOdds <= 0) {
      showRollToast('Способность потрачена', 'Нужен долгий отдых или кость хитов на коротком отдыхе', '0/1', 'fumble');
      haptic('notify', 'error');
      return;
    }
    const face = forcedFace || rollDie(6);
    const card = DATA.resources.neverTellOdds.cards.find((c) => c.roll === face);
    state.resources.neverTellOdds = 0;
    state.lastOddsRoll = {
      roll: face,
      name: card.name,
      desc: card.desc,
      forced: Boolean(forcedFace),
    };

    if (card.grantTempHp) {
      state.tempHp = Math.max(state.tempHp, card.grantTempHp);
    }

    let detail = card.desc;
    let totalLabel = `${face}: ${card.name}`;
    if (card.damageDice) {
      const dmg = rollDice(card.damageDice.count, card.damageDice.sides);
      detail = `Урон: [${dmg.rolls.join('+')}] = ${dmg.sum} ${card.damageDice.type}. ${card.desc}`;
      totalLabel = `${dmg.sum} урона`;
    }

    showRollToast(
      `Шансы (${face}/6${forcedFace ? ', Кость шарлатана' : ''}): ${card.name}`,
      detail,
      totalLabel,
      face >= 4 ? 'crit' : ''
    );
    haptic('notify', 'success');
    commit(`«Шансы» → ${face}. ${card.name}`);
  }

  function drawWonderCard() {
    if (state.wonderDrawnCount >= state.wonderDeclared) {
      showRollToast(
        'Лимит объявленных карт',
        `Уже вытянуто ${state.wonderDrawnCount} из ${state.wonderDeclared}. Увеличьте число или сбросьте счётчик.`,
        'СТОП',
        'fumble'
      );
      haptic('notify', 'warning');
      return;
    }

    const deck = DATA.deckOfWonder;
    const card = deck[Math.floor(Math.random() * deck.length)];
    state.wonderDrawnCount += 1;
    state.lastWonderCardId = card.id;

    haptic('notify', 'success');
    showRollToast(`Колода чудес: ${card.card} — ${card.name}`, card.effect, `${state.wonderDrawnCount}/${state.wonderDeclared}`);
    commit(`Колода чудес (${state.wonderDrawnCount}/${state.wonderDeclared}): ${card.card} — ${card.name}`);
  }

  function applyWonderCardEffect(cardId) {
    const card = DATA.deckOfWonder.find((c) => c.id === cardId);
    if (!card) return;

    if (card.hpBuff === '2d10') {
      const r = rollDice(2, 10);
      state.maxHpMod += r.sum;
      state.hp += r.sum;
      showRollToast('Валет♣ Начало', `+${r.sum} (${r.rolls.join('+')}) к макс. и текущим хитам на 8 ч.`, `+${r.sum}`, 'crit');
      state.customBuffs.push({ id: `${card.id}_${Date.now()}`, label: `${card.card} ${card.name} (+${r.sum} макс. ХП, 8ч)` });
      commit(`Эффект Валет♣ Начало: +${r.sum} ХП и макс. ХП`);
      return;
    }

    if (card.hpDrain === '2d10') {
      const r = rollDice(2, 10);
      const prevMax = effectiveMaxHp();
      const targetMax = Math.max(10, prevMax - r.sum);
      state.maxHpMod = targetMax - DATA.basics.baseMaxHp;
      state.hp = Math.max(0, Math.min(targetMax, state.hp - r.sum));
      showRollToast('Король♠ Конец', `−${r.sum} (${r.rolls.join('+')}) некротики и макс. ХП до долгого отдыха`, `−${r.sum}`, 'fumble');
      state.customBuffs.push({ id: `${card.id}_${Date.now()}`, label: `${card.card} ${card.name} (−${r.sum} макс. ХП)` });
      commit(`Эффект Король♠ Конец: −${r.sum} некротики, макс. ХП = ${targetMax}`);
      return;
    }

    state.customBuffs.push({ id: `${card.id}_${Date.now()}`, label: `${card.card} ${card.name}` });
    haptic('impact', 'light');
    commit(`Добавлен эффект: ${card.card} ${card.name}`);
  }

  // -------------------------------------------------------------------------
  // Rendering Helpers
  // -------------------------------------------------------------------------
  function renderPips(container, total, filled, variantClass, onClick) {
    container.innerHTML = '';
    for (let i = 0; i < total; i += 1) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pip' + (variantClass ? ` ${variantClass}` : '') + (i < filled ? ' filled' : '');
      btn.setAttribute('aria-label', `${i + 1} из ${total}`);
      btn.addEventListener('click', () => onClick(i + 1));
      container.appendChild(btn);
    }
  }

  function renderHeader() {
    const ac = state.shieldEquipped ? DATA.basics.baseAcWithShield : DATA.basics.baseAcNoShield;
    $('headerAcValue').textContent = String(ac);
    $('btnToggleShield').classList.toggle('no-shield', !state.shieldEquipped);
    $('btnHeaderEcho').classList.toggle('active', state.echoActive);
  }

  function renderCombat() {
    const maxHp = effectiveMaxHp();
    $('hpCurrent').textContent = String(state.hp);
    $('hpMax').textContent = String(maxHp);
    $('maxHpModVal').textContent = fmtSigned(state.maxHpMod);

    const hasTemp = state.tempHp > 0;
    $('hpTempBadge').classList.toggle('hidden', !hasTemp);
    $('hpTempVal').textContent = String(state.tempHp);

    const pct = Math.max(0, Math.min(100, Math.round((state.hp / maxHp) * 100)));
    const hpFill = $('hpBarFill');
    hpFill.style.width = `${pct}%`;
    hpFill.classList.toggle('low', pct <= 25);

    const tempPct = Math.min(100, Math.round((state.tempHp / maxHp) * 100));
    $('hpBarTemp').style.width = `${tempPct}%`;

    const heroCard = $('heroVisualCard');
    if (heroCard) {
      heroCard.classList.toggle('echo-on', state.echoActive);
      heroCard.classList.toggle('hp-zero', state.hp === 0);
      heroCard.classList.toggle('hp-low', state.hp > 0 && pct <= 25);
      heroCard.classList.toggle('has-temp', hasTemp);
      $('heroEchoBadge').textContent = state.echoActive ? 'Эхо: активно' : 'Эхо: нет';
      $('heroStatusBadge').textContent = state.hp === 0
        ? '0 ХП (при смерти)'
        : `${state.hp}/${maxHp} ХП${hasTemp ? ` (+${state.tempHp})` : ''}`;
    }

    const initBonus = DATA.basics.initiative + (hasBuff('Рассвет') ? DATA.basics.proficiencyBonus : 0);
    $('initDisplay').textContent = fmtSigned(initBonus);

    // Death Saves
    $('deathSavesCard').classList.toggle('dying', state.hp === 0);
    $('deathFateHint').textContent = hasBuff('Судьба')
      ? 'Туз♥ Судьба активен (спасёт на 1 ХП)'
      : state.hp === 0 ? 'В 0 хитах — кидайте спасброски!' : '';

    renderPips($('deathSuccessPips'), 3, state.deathSaves.successes, 'circle heal-pip', (idx) => {
      state.deathSaves.successes = state.deathSaves.successes === idx ? idx - 1 : idx;
      commit();
    });
    renderPips($('deathFailPips'), 3, state.deathSaves.failures, 'circle danger-pip', (idx) => {
      state.deathSaves.failures = state.deathSaves.failures === idx ? idx - 1 : idx;
      commit();
    });

    // Echo
    $('echoCard').classList.toggle('active', state.echoActive);
    $('btnToggleEcho').textContent = state.echoActive ? 'Убрать Эхо' : 'Призвать';
    $('echoStatusText').textContent = state.echoActive
      ? 'Эхо активно на поле (КЗ 17, 1 хит, в пределах 30 фт.)'
      : 'Эхо не активно (Бонусное действие, свободная клетка до 15 фт.)';

    // Hit Dice, Inspiration, Exhaustion
    $('hd10Val').textContent = `${state.hitDice.d10}/${DATA.hitDice.d10.max}`;
    $('hd8Val').textContent = `${state.hitDice.d8}/${DATA.hitDice.d8.max}`;
    $('restHd10Left').textContent = String(state.hitDice.d10);
    $('restHd8Left').textContent = String(state.hitDice.d8);

    const inspBtn = $('btnInspiration');
    inspBtn.textContent = state.inspiration ? 'Есть ★' : 'Нет';
    inspBtn.classList.toggle('active', state.inspiration);

    $('exhaustionText').textContent = `Уровень ${state.exhaustion} / 6`;
    renderPips($('exhaustionPips'), 6, state.exhaustion, 'danger-pip', (idx) => {
      state.exhaustion = state.exhaustion === idx ? idx - 1 : idx;
      commit(`Истощение: ${state.exhaustion}/6`);
    });

    // Conditions & Buffs
    const buffsList = $('activeBuffsList');
    buffsList.innerHTML = '';
    for (const cond of state.conditions) {
      const span = document.createElement('span');
      span.className = 'buff-tag cond';
      span.innerHTML = `${cond} <button type="button" class="buff-remove" aria-label="Снять">×</button>`;
      span.querySelector('button').addEventListener('click', () => {
        state.conditions = state.conditions.filter((c) => c !== cond);
        commit(`Снято состояние: ${cond}`);
      });
      buffsList.appendChild(span);
    }
    for (const buff of state.customBuffs) {
      const span = document.createElement('span');
      span.className = 'buff-tag';
      span.innerHTML = `${buff.label} <button type="button" class="buff-remove" aria-label="Удалить">×</button>`;
      span.querySelector('button').addEventListener('click', () => {
        state.customBuffs = state.customBuffs.filter((b) => b.id !== buff.id);
        commit(`Убран эффект: ${buff.label}`);
      });
      buffsList.appendChild(span);
    }

    $('activeCondCount').textContent = String(state.conditions.length);
    const condGrid = $('conditionsGrid');
    condGrid.innerHTML = '';
    for (const cond of DATA.conditions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const active = state.conditions.includes(cond);
      btn.className = 'cond-chip' + (active ? ' active' : '');
      btn.textContent = cond;
      btn.addEventListener('click', () => {
        if (active) state.conditions = state.conditions.filter((c) => c !== cond);
        else state.conditions.push(cond);
        haptic('selection');
        commit(`${active ? 'Снято' : 'Наложено'} состояние: ${cond}`);
      });
      condGrid.appendChild(btn);
    }

    // Attacks
    const atkList = $('attackList');
    atkList.innerHTML = '';
    const champBonus = hasBuff('Чемпион') ? 1 : 0;
    for (const atk of DATA.attacks) {
      const hitTotal = atk.hit + (atk.id !== 'deadly_deal' ? champBonus : 0);
      const dmgBonus = atk.dice.bonus + (atk.id !== 'deadly_deal' && atk.id !== 'claws' ? champBonus : 0);
      const item = document.createElement('div');
      item.className = 'attack-item';
      item.innerHTML = `
        <div class="attack-top">
          <div>
            <div class="attack-name">${atk.name}</div>
            <div class="card-sub">${fmtSigned(hitTotal)} к попаданию · ${atk.dmgLabel}${champBonus && atk.id !== 'deadly_deal' ? ' (+1 Чемпион)' : ''}</div>
          </div>
          <div class="attack-btns">
            <button type="button" class="btn-chip gold" data-roll-hit="${atk.id}">Атака ${fmtSigned(hitTotal)}</button>
            <button type="button" class="btn-chip danger" data-roll-dmg="${atk.id}">Урон</button>
          </div>
        </div>
        <div class="attack-note">${atk.note}</div>
      `;
      item.querySelector('[data-roll-hit]').addEventListener('click', () => {
        rollD20Check(`Атака: ${atk.name}`, hitTotal);
      });
      item.querySelector('[data-roll-dmg]').addEventListener('click', () => {
        const res = rollDice(atk.dice.count, atk.dice.sides);
        const total = Math.max(1, res.sum + dmgBonus);
        showRollToast(
          `Урон: ${atk.name}`,
          `${atk.dice.count}к${atk.dice.sides}(${res.rolls.join('+')}) ${fmtSigned(dmgBonus)} ${atk.dice.damageType}`,
          total
        );
        haptic('impact', 'medium');
        addLog(`Урон (${atk.name}): ${total} ${atk.dice.damageType}`);
        persistState();
        renderLog();
      });
      atkList.appendChild(item);
    }
  }

  function renderAbilities() {
    renderPips($('secondWindPips'), 1, state.resources.secondWind, 'heal-pip', (idx) => {
      state.resources.secondWind = state.resources.secondWind === idx ? 0 : 1;
      commit();
    });
    renderPips($('actionSurgePips'), 1, state.resources.actionSurge, '', (idx) => {
      state.resources.actionSurge = state.resources.actionSurge === idx ? 0 : 1;
      commit();
    });
    renderPips($('trickPointsPips'), 4, state.resources.trickPoints, '', (idx) => {
      state.resources.trickPoints = state.resources.trickPoints === idx ? idx - 1 : idx;
      commit();
    });
    renderPips($('unleashPips'), 2, state.resources.unleashIncarnation, 'echo-pip', (idx) => {
      state.resources.unleashIncarnation = state.resources.unleashIncarnation === idx ? idx - 1 : idx;
      commit();
    });
    renderPips($('oddsPips'), 1, state.resources.neverTellOdds, '', (idx) => {
      state.resources.neverTellOdds = state.resources.neverTellOdds === idx ? 0 : 1;
      commit();
    });
    renderPips($('sprayCardsPips'), 1, state.resources.sprayOfCards, 'echo-pip', (idx) => {
      state.resources.sprayOfCards = state.resources.sprayOfCards === idx ? 0 : 1;
      commit();
    });
    renderPips($('oracleDivinationPips'), 1, state.resources.oracleDivination, '', (idx) => {
      state.resources.oracleDivination = state.resources.oracleDivination === idx ? 0 : 1;
      commit();
    });

    // Charlatan Die face picker 1-6 for Odds
    const dieBtns = $('charlatanOddsBtns');
    dieBtns.innerHTML = '';
    for (let f = 1; f <= 6; f += 1) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn-chip gold';
      b.textContent = String(f);
      b.addEventListener('click', () => executeOddsCard(f));
      dieBtns.appendChild(b);
    }

    const oddsBox = $('oddsLastResult');
    if (state.lastOddsRoll) {
      oddsBox.classList.remove('hidden');
      oddsBox.innerHTML = `<strong>${state.lastOddsRoll.roll}. ${state.lastOddsRoll.name}</strong><div class="card-sub">${state.lastOddsRoll.desc}</div>`;
    } else {
      oddsBox.classList.add('hidden');
    }

    const oddsTable = $('oddsTable');
    oddsTable.innerHTML = '';
    for (const c of DATA.resources.neverTellOdds.cards) {
      const row = document.createElement('div');
      row.className = 'odds-row';
      row.innerHTML = `<strong>${c.roll}. ${c.name}</strong> — ${c.desc}`;
      oddsTable.appendChild(row);
    }

    $('coinResultText').textContent = state.lastCoinFlip || '';

    // Oracle Portent
    $('oraclePortentVal').textContent = state.oraclePortent === null
      ? '—'
      : state.oraclePortentUsed
        ? `${state.oraclePortent} (исп.)`
        : String(state.oraclePortent);
    $('oracleRepeatChance').textContent = `${state.oracleRepeatCount * 25}%`;

    // Passive Features & Special Items
    const passiveList = $('passiveFeaturesList');
    passiveList.innerHTML = '';
    for (const pf of DATA.passiveFeatures) {
      const el = document.createElement('div');
      el.className = 'passive-item';
      el.innerHTML = `<strong>${pf.title} (${pf.source})</strong><div>${pf.desc}</div>`;
      passiveList.appendChild(el);
    }
    for (const item of DATA.specialItems) {
      const el = document.createElement('div');
      el.className = 'passive-item';
      el.innerHTML = `<strong>${item.name} — ${item.rarity}</strong><div>${item.desc}</div>`;
      passiveList.appendChild(el);
    }
  }

  function suitClass(suit) {
    if (suit === 'hearts' || suit === 'diamonds') return 'suit-red';
    if (suit === 'joker') return 'suit-joker';
    return 'suit-black';
  }

  function renderDecks() {
    $('declareCountVal').textContent = String(state.wonderDeclared);
    $('drawnCounterText').textContent = `Вытянуто: ${state.wonderDrawnCount} / ${state.wonderDeclared}`;

    const stage = $('drawnCardStage');
    const lastCard = DATA.deckOfWonder.find((c) => c.id === state.lastWonderCardId);
    if (lastCard) {
      stage.classList.remove('hidden');
      stage.innerHTML = `
        <div class="wonder-card-title ${suitClass(lastCard.suit)}">${lastCard.card} — ${lastCard.name}</div>
        <p class="ability-desc" style="color: var(--text);">${lastCard.effect}</p>
        <button type="button" class="btn-chip gold" id="btnApplyLastWonder">Применить / В активные эффекты</button>
      `;
      $('btnApplyLastWonder').addEventListener('click', () => applyWonderCardEffect(lastCard.id));
    } else {
      stage.classList.add('hidden');
    }

    const q = ($('deckSearchInput').value || '').trim().toLowerCase();
    const refList = $('wonderReferenceList');
    refList.innerHTML = '';
    for (const c of DATA.deckOfWonder) {
      const haystack = `${c.card} ${c.name} ${c.effect}`.toLowerCase();
      if (q && !haystack.includes(q)) continue;
      const item = document.createElement('div');
      item.className = 'wonder-ref-item';
      item.innerHTML = `
        <div class="wonder-ref-head">
          <strong class="${suitClass(c.suit)}">${c.card} — ${c.name}</strong>
          <button type="button" class="btn-ghost-sm">В эффекты</button>
        </div>
        <div class="card-sub">${c.effect}</div>
      `;
      item.querySelector('button').addEventListener('click', () => applyWonderCardEffect(c.id));
      refList.appendChild(item);
    }

    renderLog();
  }

  function renderLog() {
    const logEl = $('sessionLogList');
    logEl.innerHTML = '';
    if (!state.log.length) {
      logEl.innerHTML = '<div class="card-sub">Записей пока нет. Броски и события появятся здесь.</div>';
      return;
    }
    for (const entry of state.log) {
      const div = document.createElement('div');
      div.className = 'log-entry';
      div.innerHTML = `<span class="log-time">${entry.time}</span>${entry.text}`;
      logEl.appendChild(div);
    }
  }

  function renderSheet() {
    const abGrid = $('abilitiesGrid');
    abGrid.innerHTML = '';
    for (const ab of DATA.abilities) {
      const box = document.createElement('div');
      box.className = 'ability-box';
      box.innerHTML = `
        <div class="ability-box-name">${ab.short}</div>
        <div class="ability-box-mod">${fmtSigned(ab.mod)}</div>
        <div class="ability-box-score">${ab.score}</div>
        <div class="ability-box-btns">
          <button type="button" data-check="${ab.key}">Пров.</button>
          <button type="button" class="${ab.saveProf ? 'prof' : ''}" data-save="${ab.key}">Спас ${fmtSigned(ab.save)}</button>
        </div>
      `;
      box.querySelector('[data-check]').addEventListener('click', () => rollD20Check(`Проверка ${ab.name}`, ab.mod));
      box.querySelector('[data-save]').addEventListener('click', () => rollD20Check(`Спасбросок ${ab.name}`, ab.save));
      abGrid.appendChild(box);
    }

    const skillsList = $('skillsList');
    skillsList.innerHTML = '';
    for (const sk of DATA.skills) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'skill-row';
      btn.innerHTML = `
        <span class="skill-left">
          <span class="skill-prof-dot ${sk.prof ? 'active' : ''}"></span>
          <span>${sk.name}</span>
          <span class="skill-attr">(${sk.ability})</span>
        </span>
        <span class="skill-bonus">${fmtSigned(sk.bonus)}</span>
      `;
      btn.addEventListener('click', () => rollD20Check(`Навык: ${sk.name}`, sk.bonus));
      skillsList.appendChild(btn);
    }

    const coinsGrid = $('coinsGrid');
    coinsGrid.innerHTML = '';
    const coinLabels = [
      ['mm', 'ММ'],
      ['sm', 'СМ'],
      ['zm', 'ЗМ'],
      ['em', 'ЭМ'],
      ['pm', 'ПМ'],
    ];
    for (const [key, label] of coinLabels) {
      const box = document.createElement('div');
      box.className = 'coin-box';
      box.innerHTML = `<label for="coin_${key}">${label}</label><input id="coin_${key}" type="number" inputmode="numeric" min="0" value="${state.coins[key] || 0}" />`;
      box.querySelector('input').addEventListener('change', (e) => {
        state.coins[key] = Math.max(0, Number(e.target.value) || 0);
        persistState();
      });
      coinsGrid.appendChild(box);
    }

    const eqList = $('equipmentList');
    eqList.innerHTML = DATA.equipment.map((e) => `<div>• ${e}</div>`).join('');

    const b = DATA.basics;
    $('bioBlock').innerHTML = `
      <div><strong>Вид и предыстория:</strong> ${b.race}, ${b.background} (${b.alignment})</div>
      <div><strong>Габариты:</strong> ${b.size}, грузоподъёмность ${b.carryCapacity}, прыжок В/Д: ${b.jumpHigh} / ${b.jumpLong}</div>
      <div><strong>Опыт:</strong> ${b.xp.toLocaleString('ru-RU')} XP · Скорость ${b.speed} (лазание ${b.climbSpeed})</div>
      <div><strong>Внешность:</strong> ${b.appearance}</div>
      <div><strong>Умение предыстории (${b.backgroundFeature.name}):</strong> ${b.backgroundFeature.desc}</div>
      <div><strong>Доспехи:</strong> ${b.proficiencies.armor.join(', ')}</div>
      <div><strong>Оружие:</strong> ${b.proficiencies.weapons.join(', ')}</div>
      <div><strong>Инструменты:</strong> ${b.proficiencies.tools.join(', ')}</div>
      <div><strong>Языки и чувства:</strong> ${b.proficiencies.languages.join(', ')}; ${b.proficiencies.senses.join(', ')}</div>
    `;
  }

  function render() {
    renderHeader();
    renderCombat();
    renderAbilities();
    renderDecks();
    renderSheet();
  }

  // -------------------------------------------------------------------------
  // Modals & Event Wiring
  // -------------------------------------------------------------------------
  function openModal(id) {
    $(id).classList.remove('hidden');
  }

  function closeModal(id) {
    $(id).classList.add('hidden');
  }

  function openDialog(title, htmlContent) {
    $('dialogTitle').textContent = title;
    $('dialogBody').innerHTML = htmlContent;
    openModal('dialogModal');
  }

  function bindEvents() {
    // Bottom Navigation
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.target;
        document.querySelectorAll('.nav-btn').forEach((b) => b.classList.toggle('active', b === btn));
        document.querySelectorAll('.tab-panel').forEach((p) => p.classList.toggle('active', p.dataset.tab === target));
        haptic('selection');
      });
    });

    // Modal close handlers
    document.querySelectorAll('[data-close-modal]').forEach((btn) => {
      btn.addEventListener('click', () => closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll('.modal-backdrop').forEach((bd) => {
      bd.addEventListener('click', (e) => {
        if (e.target === bd) bd.classList.add('hidden');
      });
    });

    // Top Header Actions
    $('btnOpenPortrait').addEventListener('click', () => openModal('portraitModal'));
    $('heroVisualCard').addEventListener('click', () => openModal('portraitModal'));
    $('btnToggleShield').addEventListener('click', () => {
      state.shieldEquipped = !state.shieldEquipped;
      haptic('impact', 'light');
      commit(state.shieldEquipped ? 'Щит надет (КЗ 18)' : 'Щит снят (КЗ 16)');
    });
    $('btnHeaderEcho').addEventListener('click', () => {
      state.echoActive = !state.echoActive;
      haptic('impact', 'medium');
      commit(state.echoActive ? 'Эхо проявлено (КЗ 17, 1 ХП)' : 'Эхо убрано');
    });
    $('btnOpenRest').addEventListener('click', () => openModal('restModal'));

    // HP Controls
    document.querySelectorAll('[data-hp-delta]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const delta = Number(btn.dataset.hpDelta);
        if (delta < 0) applyDamage(Math.abs(delta));
        else applyHeal(delta);
      });
    });

    const getCustomNum = () => {
      const input = $('hpCustomInput');
      const val = Number(input.value);
      if (!val || val <= 0) return 0;
      input.value = '';
      return val;
    };
    $('btnApplyDamage').addEventListener('click', () => applyDamage(getCustomNum()));
    $('btnApplyHeal').addEventListener('click', () => applyHeal(getCustomNum()));
    $('btnApplyTemp').addEventListener('click', () => applyTempHp(getCustomNum()));
    $('btnClearTemp').addEventListener('click', () => {
      state.tempHp = 0;
      commit('Временные хиты сброшены');
    });
    $('btnMaxModMinus').addEventListener('click', () => {
      const nextMax = Math.max(10, effectiveMaxHp() - 1);
      state.maxHpMod = nextMax - DATA.basics.baseMaxHp;
      state.hp = Math.min(state.hp, nextMax);
      commit(`Макс. хиты изменены: ${nextMax}`);
    });
    $('btnMaxModPlus').addEventListener('click', () => {
      state.maxHpMod += 1;
      commit(`Макс. хиты изменены: ${effectiveMaxHp()}`);
    });

    // Death Save Roll
    $('btnRollDeathSave').addEventListener('click', () => {
      const r = rollDie(20);
      if (r === 20) {
        state.hp = 1;
        state.deathSaves.successes = 0;
        state.deathSaves.failures = 0;
        showRollToast('Спасбросок от смерти: 20!', 'Крит! Вы приходите в сознание с 1 ХП.', '20', 'crit');
        commit('Спасбросок от смерти: 20 → 1 ХП!');
        return;
      }
      if (r === 1) {
        state.deathSaves.failures = Math.min(3, state.deathSaves.failures + 2);
        showRollToast('Спасбросок от смерти: 1!', 'Критический провал (+2 провала)', '1', 'fumble');
        commit('Спасбросок от смерти: 1 (+2 провала)');
        return;
      }
      if (r >= 10) {
        state.deathSaves.successes = Math.min(3, state.deathSaves.successes + 1);
        showRollToast('Спасбросок от смерти', 'Успех (10+)', r, 'crit');
        commit(`Спасбросок от смерти: ${r} (успех)`);
      } else {
        state.deathSaves.failures = Math.min(3, state.deathSaves.failures + 1);
        showRollToast('Спасбросок от смерти', 'Провал (<10)', r, 'fumble');
        commit(`Спасбросок от смерти: ${r} (провал)`);
      }
    });

    // Echo Actions
    $('btnToggleEcho').addEventListener('click', () => {
      state.echoActive = !state.echoActive;
      haptic('impact', 'medium');
      commit(state.echoActive ? 'Проявление эха: призвано' : 'Проявление эха: убрано');
    });
    $('btnEchoSwap').addEventListener('click', () => {
      if (!state.echoActive) {
        showRollToast('Эхо не призвано', 'Сначала призовите эхо бонусным действием', '—', 'fumble');
        return;
      }
      showRollToast('Обмен местами с Эхом', 'Потрачено бонусное действие и 15 фт. перемещения', '15 фт.');
      haptic('impact', 'light');
      commit('Телепортация на место Эха (−15 фт. перемещения)');
    });
    $('btnEchoInfo').addEventListener('click', () => {
      openDialog('Проявление эха (3 ур.)', `<p class="ability-desc" style="color:var(--text)">${DATA.echo.rules}</p>`);
    });

    // Hit Dice & Inspiration
    $('btnUseHd10').addEventListener('click', () => spendHitDie('d10', false));
    $('btnUseHd8').addEventListener('click', () => spendHitDie('d8', false));
    $('btnInspiration').addEventListener('click', () => {
      state.inspiration = !state.inspiration;
      haptic('selection');
      commit(state.inspiration ? 'Получено Героическое вдохновение' : 'Потрачено Героическое вдохновение');
    });

    // Custom Buff Dialog
    $('btnAddCustomBuff').addEventListener('click', () => {
      openDialog(
        'Добавить эффект / заметку',
        `
        <input type="text" id="customBuffInput" class="num-input" style="width:100%;margin-bottom:10px;" placeholder="Например: Слава королю (+8 врем. ХП)" />
        <button type="button" class="btn-action gold wide" id="btnSaveCustomBuff">Добавить</button>
        `
      );
      $('btnSaveCustomBuff').addEventListener('click', () => {
        const val = ($('customBuffInput').value || '').trim();
        if (!val) return;
        state.customBuffs.push({ id: `custom_${Date.now()}`, label: val });
        closeModal('dialogModal');
        commit(`Добавлен эффект: ${val}`);
      });
    });

    // Abilities Tab
    $('btnUseSecondWind').addEventListener('click', () => {
      if (state.resources.secondWind <= 0) {
        showRollToast('Второе дыхание потрачено', 'Восстановится после короткого отдыха', '0/1', 'fumble');
        return;
      }
      state.resources.secondWind = 0;
      const r = rollDie(10);
      const heal = r + 5;
      const prev = state.hp;
      state.hp = Math.min(effectiveMaxHp(), state.hp + heal);
      if (state.hp > 0) {
        state.deathSaves.successes = 0;
        state.deathSaves.failures = 0;
      }
      showRollToast('Второе дыхание', `1к10(${r}) + 5 = +${heal} ХП`, `+${heal}`, 'crit');
      haptic('notify', 'success');
      commit(`Второе дыхание: 1к10(${r})+5 = +${heal} ХП (${prev} → ${state.hp})`);
    });

    $('btnUseActionSurge').addEventListener('click', () => {
      if (state.resources.actionSurge <= 0) {
        showRollToast('Всплеск действий потрачен', 'Восстановится после короткого отдыха', '0/1', 'fumble');
        return;
      }
      state.resources.actionSurge = 0;
      showRollToast('Всплеск действий', 'Получено +1 действие в этот ход (не совмещать с Перегрузкой)', '+1');
      haptic('impact', 'medium');
      commit('Использован Всплеск действий');
    });

    document.querySelectorAll('[data-spend-trick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        spendTrickPoints(Number(btn.dataset.spendTrick), btn.dataset.trickName);
      });
    });

    document.querySelectorAll('[data-superiority]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const count = Number(btn.dataset.superiority);
        if (!spendTrickPoints(count, `Превосходство (${count}к4)`)) return;
        const r = rollDice(count, 4);
        showRollToast(`Превосходство (${count}к4)`, `Кубики: [${r.rolls.join(' + ')}]`, `+${r.sum}`, 'crit');
        addLog(`Превосходство (${count}к4): +${r.sum} [${r.rolls.join('+')}]`);
        persistState();
        renderLog();
      });
    });

    $('btnUseUnleash').addEventListener('click', () => {
      if (state.resources.unleashIncarnation <= 0) {
        showRollToast('Заряды закончились', 'Высвобождение инкарнации восстановится на долгом отдыхе', '0/2', 'fumble');
        return;
      }
      state.resources.unleashIncarnation -= 1;
      showRollToast('Высвобождение инкарнации', 'Совершите ещё 1 рукопашную атаку из клетки Эха', `${state.resources.unleashIncarnation}/2`);
      haptic('impact', 'medium');
      commit(`Высвобождение инкарнации (осталось ${state.resources.unleashIncarnation}/2)`);
    });

    $('btnRollOdds').addEventListener('click', () => executeOddsCard(null));
    $('btnRechargeOddsHd').addEventListener('click', () => {
      if (state.resources.neverTellOdds >= 1) {
        showRollToast('Уже заряжено', 'Способность готова к использованию (1/1)', '1/1');
        return;
      }
      if (state.hitDice.d8 > 0) spendHitDie('d8', true);
      else if (state.hitDice.d10 > 0) spendHitDie('d10', true);
      else showRollToast('Нет костей хитов', 'Не осталось доступных костей хитов для перезарядки', '0', 'fumble');
    });

    $('btnFlipCoin').addEventListener('click', () => {
      const r = rollDie(4);
      const isAdv = r <= 2;
      const text = isAdv ? `1к4 = ${r} → Преимущество!` : `1к4 = ${r} → Помеха!`;
      state.lastCoinFlip = text;
      showRollToast('Монета Экафлипа', isAdv ? 'Преимущество на следующую проверку навыка' : 'Помеха на следующую проверку навыка', r, isAdv ? 'crit' : 'fumble');
      haptic('impact', 'medium');
      commit(`Монета Экафлипа: ${text}`);
    });

    $('btnUseSprayCards').addEventListener('click', () => {
      if (state.resources.sprayOfCards <= 0) {
        showRollToast('Заряд потрачен', 'Разбрасывание карт восстанавливается на рассвете', '0/1', 'fumble');
        return;
      }
      state.resources.sprayOfCards = 0;
      const r = rollDice(3, 10);
      showRollToast(
        'Разбрасывание карт (Сл 15 ЛОВ)',
        `Конус 15 фт. Урон: [${r.rolls.join('+')}] силовым полем + ослепление (успех: половина)`,
        r.sum,
        'crit'
      );
      haptic('notify', 'success');
      commit(`Разбрасывание карт (Сл 15): 3к10 = ${r.sum} силовым полем`);
    });

    $('btnRollOracle').addEventListener('click', () => {
      const r = rollDie(20);
      state.oraclePortent = r;
      state.oraclePortentUsed = false;
      showRollToast('Колода оракула (10 мин. гадания)', 'Записан бросок к20 на 8 часов', r, r === 20 ? 'crit' : '');
      haptic('notify', 'success');
      commit(`Колода оракула: записан к20 = ${r}`);
    });

    $('btnUseOraclePortent').addEventListener('click', () => {
      if (state.oraclePortent === null || state.oraclePortentUsed) {
        showRollToast('Нет активного к20', 'Сначала бросьте к20 для Колоды оракула', '—', 'fumble');
        return;
      }
      state.oraclePortentUsed = true;
      showRollToast('Колода оракула (Реакция)', `Бросок к20 существа в 60 фт. заменён на ${state.oraclePortent}`, state.oraclePortent);
      haptic('impact', 'medium');
      commit(`Колода оракула: к20 (${state.oraclePortent}) применён реакцией`);
    });

    $('btnUseDivination').addEventListener('click', () => {
      if (state.resources.oracleDivination > 0) {
        state.resources.oracleDivination = 0;
        showRollToast('Предсказание (4 круг)', 'Задайте Мастеру вопрос о событии в ближайшие 7 дней', '1/1');
        commit('Использовано «Предсказание» (Колода оракула)');
      } else {
        state.oracleRepeatCount += 1;
        const chance = state.oracleRepeatCount * 25;
        showRollToast('Повторное Предсказание', `Шанс случайного ответа Мастера: ${chance}%`, `${chance}%`, 'fumble');
        commit(`Повторное Предсказание (риск случайного ответа ${chance}%)`);
      }
    });

    $('btnAddOracleRepeat').addEventListener('click', () => {
      state.oracleRepeatCount += 1;
      commit(`Счётчик повторов Предсказания: ${state.oracleRepeatCount * 25}%`);
    });

    // Deck of Wonder
    $('btnDeclareMinus').addEventListener('click', () => {
      state.wonderDeclared = Math.max(1, state.wonderDeclared - 1);
      commit();
    });
    $('btnDeclarePlus').addEventListener('click', () => {
      state.wonderDeclared = Math.min(22, state.wonderDeclared + 1);
      commit();
    });
    $('btnDrawWonder').addEventListener('click', drawWonderCard);
    $('btnResetWonderSession').addEventListener('click', () => {
      state.wonderDrawnCount = 0;
      state.lastWonderCardId = null;
      commit('Счётчик вытягивания Колоды чудес сброшен');
    });
    $('deckSearchInput').addEventListener('input', renderDecks);
    $('btnClearLog').addEventListener('click', () => {
      state.log = [];
      persistState();
      renderLog();
    });

    // Rest Modal Actions
    $('btnRestHd10').addEventListener('click', () => spendHitDie('d10', false));
    $('btnRestHd8').addEventListener('click', () => spendHitDie('d8', false));

    $('btnConfirmShortRest').addEventListener('click', () => {
      state.resources.secondWind = DATA.resources.secondWind.max;
      state.resources.actionSurge = DATA.resources.actionSurge.max;
      state.resources.trickPoints = DATA.resources.trickPoints.max;

      const wantRecharge = $('chkRechargeOdds').checked;
      let extra = '';
      if (wantRecharge && state.resources.neverTellOdds === 0) {
        if (state.hitDice.d8 > 0) {
          state.hitDice.d8 -= 1;
          state.resources.neverTellOdds = 1;
          extra = ' + «Шансы» (за к8)';
        } else if (state.hitDice.d10 > 0) {
          state.hitDice.d10 -= 1;
          state.resources.neverTellOdds = 1;
          extra = ' + «Шансы» (за к10)';
        }
      }
      $('chkRechargeOdds').checked = false;
      closeModal('restModal');
      haptic('notify', 'success');
      showRollToast('Короткий отдых завершён', `Восстановлены Второе дыхание, Всплеск, Трюки${extra}`, 'OK', 'crit');
      commit(`Короткий отдых: ресурсы восстановлены${extra}`);
    });

    $('btnConfirmLongRest').addEventListener('click', () => {
      state.hp = effectiveMaxHp();
      state.deathSaves.successes = 0;
      state.deathSaves.failures = 0;
      state.exhaustion = Math.max(0, state.exhaustion - 1);

      // Restore half total Hit Dice (6 / 2 = 3): prefer d10 first, then d8
      let toRestore = 3;
      const addD10 = Math.min(toRestore, DATA.hitDice.d10.max - state.hitDice.d10);
      state.hitDice.d10 += addD10;
      toRestore -= addD10;
      const addD8 = Math.min(toRestore, DATA.hitDice.d8.max - state.hitDice.d8);
      state.hitDice.d8 += addD8;

      state.resources.secondWind = DATA.resources.secondWind.max;
      state.resources.actionSurge = DATA.resources.actionSurge.max;
      state.resources.trickPoints = DATA.resources.trickPoints.max;
      state.resources.unleashIncarnation = DATA.resources.unleashIncarnation.max;
      state.resources.neverTellOdds = DATA.resources.neverTellOdds.max;
      state.oracleRepeatCount = 0;

      const withDawn = $('chkLongRestDawn').checked;
      if (withDawn) {
        state.resources.sprayOfCards = DATA.resources.sprayOfCards.max;
        state.resources.oracleDivination = DATA.resources.oracleDivination.max;
      }

      closeModal('restModal');
      haptic('notify', 'success');
      showRollToast('Долгий отдых завершён', 'Не забудьте погадать на Колоде оракула (10 мин., к20)', `${state.hp} ХП`, 'crit');
      commit(`Долгий отдых завершён${withDawn ? ' (+ рассвет)' : ''}`);
    });

    $('btnConfirmDawn').addEventListener('click', () => {
      state.resources.sprayOfCards = DATA.resources.sprayOfCards.max;
      state.resources.oracleDivination = DATA.resources.oracleDivination.max;
      closeModal('restModal');
      haptic('notify', 'success');
      showRollToast('Наступил рассвет', 'Восстановлены Разбрасывание карт и Предсказание', '1/1', 'crit');
      commit('Рассвет: заряды колод восстановлены');
    });

    // Export / Import / Reset
    $('btnExportState').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'ecaflip-state.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    $('btnImportState').addEventListener('click', () => $('importFileInput').click());
    $('importFileInput').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        try {
          state = mergeLoadedState(JSON.parse(String(reader.result)));
          commit('Импортировано сохранение JSON');
          showRollToast('Импорт выполнен', 'Состояние персонажа загружено', 'OK', 'crit');
        } catch {
          showRollToast('Ошибка импорта', 'Некорректный JSON-файл', 'ERR', 'fumble');
        }
      };
      reader.readAsText(file);
      e.target.value = '';
    });

    $('btnResetAll').addEventListener('click', () => {
      openDialog(
        'Сбросить лист?',
        `
        <p class="ability-desc" style="color:var(--text)">Все текущие хиты, заряды, монеты и журнал вернутся к исходным значениям из PDF.</p>
        <button type="button" class="btn-action danger wide" id="btnConfirmReset">Да, сбросить</button>
        `
      );
      $('btnConfirmReset').addEventListener('click', () => {
        state = createDefaultState();
        closeModal('dialogModal');
        commit('Лист сброшен к значениям из PDF');
      });
    });
  }

  function initTelegram() {
    if (!tg) return;
    try {
      tg.ready();
      tg.expand();
      if (tg.setHeaderColor) tg.setHeaderColor('#0d0c12');
      if (tg.setBackgroundColor) tg.setBackgroundColor('#0d0c12');
    } catch {}
  }

  initTelegram();
  bindEvents();
  loadInitialState();
  render();
})();
