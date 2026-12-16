export const CMD_CHANGE_HERO_SKILLS_INDEX = 1345;
export const PUSH_HERO_INFO = 10906;

/**
 * 读取游戏英雄对象的技能组索引。
 * 0 与 1 同为合法值，因此不能用 `x | 0 || 1` 这类兜底——那会把第 0 组错读成 1，
 * 进而把「原始组」基线和恢复目标一起带偏。只有读不到整数时才返回 null（表示不可判定）。
 * @param {object|null} hero UserData.Heros 中的英雄对象
 * @returns {number|null}
 */
export function readHeroSkillsIndex(hero) {
  if (!hero) return null;
  const raw = hero._skillsIndex;
  const value = Number(raw);
  return Number.isInteger(value) ? value : null;
}

/** 跨调用方共享：同一英雄的切组请求必须排队，避免两个 feat 相互覆盖目标组。 */
const heroSwitchTails = new Map();

/**
 * 被服务器拒绝后的冷却时长（毫秒）。服务器判参数错误后立即重试只会连续弹错误框，
 * 实测 0.5 秒内同一批三英雄重复 3 轮共 9 次；冷却期内直接返回失败、不再发包。
 */
const REJECT_COOLDOWN_MS = 60 * 1000;

/** heroId → 冷却截止时间戳（ms）。仅进程内有效，刷新后重新试探一次。 */
const heroRejectUntil = new Map();

/**
 * 英雄技能组切换协调器：统一 10906 waiter、按英雄串行化 1345，并在 push 超时后复核本地权威态。
 * switchSkillsIndex 的 ok 表示请求已受理；confirmed 表示 push 或本地态已确认，严格调用方应只认 confirmed。
 * @param {{send:Function,readSkillsIndex?:(heroId:number)=>number|null,timeoutMs?:number}} deps
 */
export function createHeroLoadout(deps) {
  const send = deps.send;
  const readSkillsIndex =
    deps.readSkillsIndex ||
    function () {
      return null;
    };
  const defaultTimeoutMs = deps.timeoutMs == null ? 3000 : deps.timeoutMs;
  /** @type {Array<{heroId:number,pred:Function,resolve:Function,timer:*}>} */
  const waiters = [];
  let subscribed = false;

  function onHeroInfoPush(ev) {
    const data = ev && ev.data;
    const hero = data && data.hero;
    const heroId = hero ? Number(hero.id) | 0 : 0;
    if (!heroId) return;
    for (let i = waiters.length - 1; i >= 0; i--) {
      const waiter = waiters[i];
      if (waiter.heroId !== heroId) continue;
      let matched = false;
      try {
        matched = waiter.pred(hero);
      } catch (e) {
        // 只读谓词异常按未命中处理。
      }
      if (!matched) continue;
      waiters.splice(i, 1);
      clearTimeout(waiter.timer);
      waiter.resolve(hero);
    }
  }

  function waitForHero(heroId, pred, timeoutMs) {
    if (!subscribed) {
      const inactive = Promise.resolve(null);
      inactive.cancel = function () {};
      return inactive;
    }
    let cancel;
    const promise = new Promise(function (resolve) {
      const waiter = { heroId: heroId | 0, pred: pred, resolve: resolve, timer: null };
      cancel = function () {
        if (waiter.timer) clearTimeout(waiter.timer);
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        resolve(null);
      };
      waiter.timer = setTimeout(cancel, timeoutMs == null ? defaultTimeoutMs : timeoutMs);
      waiters.push(waiter);
    });
    promise.cancel = cancel;
    return promise;
  }

  async function switchOne(heroId, skillsIndex, timeoutMs) {
    // 冷却期内不再发包：上次已被服务器拒绝，重发只会让错误框连弹。
    if ((heroRejectUntil.get(heroId) || 0) > Date.now()) {
      return { ok: false, confirmed: false, via: 'cooldown', ret: null };
    }
    let known;
    try {
      known = readSkillsIndex(heroId);
    } catch (e) {
      known = null;
    }
    // 本地权威态已在目标组：不发这个「原地切组」请求，服务器会把它判成参数错误。
    if (Number.isInteger(known) && known === skillsIndex) {
      return { ok: true, confirmed: true, via: 'noop', ret: null, skillsIndex: known };
    }
    const ack = waitForHero(
      heroId,
      function (hero) {
        return (hero.skillsIndex | 0) === skillsIndex;
      },
      timeoutMs,
    );
    let ret;
    try {
      ret = await send(CMD_CHANGE_HERO_SKILLS_INDEX, { heroId: heroId, skillsIndex: skillsIndex });
    } catch (error) {
      ack.cancel();
      return { ok: false, confirmed: false, via: 'rejected', ret: null, error: error };
    }
    if (!ret || !ret.ok) {
      ack.cancel();
      heroRejectUntil.set(heroId, Date.now() + REJECT_COOLDOWN_MS);
      return { ok: false, confirmed: false, via: 'rejected', ret: ret || null };
    }
    heroRejectUntil.delete(heroId);
    const hero = await ack;
    if (hero) return { ok: true, confirmed: true, via: 'push', ret: ret, hero: hero };

    let current;
    try {
      current = readSkillsIndex(heroId);
    } catch (e) {
      current = null;
    }
    if (Number.isInteger(current) && current === skillsIndex) {
      return { ok: true, confirmed: true, via: 'local', ret: ret, skillsIndex: current | 0 };
    }
    return { ok: true, confirmed: false, via: 'unconfirmed', ret: ret, skillsIndex: current };
  }

  function switchSkillsIndex(heroId, skillsIndex, options) {
    heroId = Number(heroId) | 0;
    skillsIndex = Number(skillsIndex) | 0;
    const previous = heroSwitchTails.get(heroId) || Promise.resolve();
    const current = previous.then(
      function () {
        return switchOne(heroId, skillsIndex, options && options.timeoutMs);
      },
      function () {
        return switchOne(heroId, skillsIndex, options && options.timeoutMs);
      },
    );
    const tail = current.catch(function () {});
    heroSwitchTails.set(heroId, tail);
    tail.then(function () {
      if (heroSwitchTails.get(heroId) === tail) heroSwitchTails.delete(heroId);
    });
    return current;
  }

  function install(ctx) {
    subscribed = true;
    ctx.on.push(PUSH_HERO_INFO, onHeroInfoPush);
  }

  function pause() {
    subscribed = false;
    const pending = waiters.splice(0, waiters.length);
    for (let i = 0; i < pending.length; i++) {
      clearTimeout(pending[i].timer);
      pending[i].resolve(null);
    }
  }

  return {
    install: install,
    pause: pause,
    waitForHero: waitForHero,
    switchSkillsIndex: switchSkillsIndex,
    onHeroInfoPush: onHeroInfoPush,
  };
}
