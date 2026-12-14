import { createCycle } from '../../../core/cycle.js';
import { CMD_BAG_USE } from './constants.js';

const ITEM_STRONG_BAIT = 41006;
const CHECK_MS = 1000;
const SYNC_MS = 8000;

// 暂停或重建引擎不能抹掉本场在途请求和未确认的消耗。
let attempt = null;

export class BaitEngine {
  #env;
  #cycle;

  constructor(env) {
    this.#env = env;
  }

  start() {
    const env = this.#env;
    this.#cycle = createCycle({
      run: () => this.#tick(),
      alive: () => !!this.#cycle && env.alive(),
      fallback: CHECK_MS,
      log: env.log,
      label: 'strong-bait',
    });
    this.#cycle.kick();
  }

  stop() {
    this.#cycle?.dispose();
    this.#cycle = null;
  }

  async #tick() {
    const { secret } = this.#env;
    if (!this.#cycle || !this.#env.alive() || !this.#env.realmActive() ||
        this.#env.cfg().autoStrongBait !== true) return CHECK_MS;
    const base = secret.getRoomBaseInfo();
    const rawBegin = base?.fightBeginTime;
    const rawEnd = base?.fightEndTime;
    const begin = Number(rawBegin?.toNumber?.() ?? rawBegin);
    const end = Number(rawEnd?.toNumber?.() ?? rawEnd);
    const now = Date.now();
    const { selfUid } = secret.teamContext();
    if (!(begin > 1e11 && begin <= now && end > now) || !selfUid) return CHECK_MS;
    if (attempt?.state === 'sending') return CHECK_MS;
    if (attempt && (attempt.begin !== begin || attempt.uid !== selfUid)) attempt = null;
    if (attempt?.state === 'blocked') return CHECK_MS;
    const count = secret.getItemNumById(ITEM_STRONG_BAIT);
    if (attempt) {
      if (now >= attempt.deadline) {
        attempt.state = 'blocked';
        this.#env.log.warn('strong-bait: inventory change not confirmed; stopped for this match.');
        return CHECK_MS;
      }
      if (count !== attempt.count - 1) return CHECK_MS;
      attempt = null;
      return CHECK_MS;
    }
    if (!(count > 0) || secret.isSecretSending(CMD_BAG_USE)) return CHECK_MS;

    const pending = { begin, uid: selfUid, count, state: 'sending', deadline: 0 };
    attempt = pending;
    try {
      // 测试口径：只传道具信息，不沿用治疗的 marchId。
      const ret = await secret.sendSecret(CMD_BAG_USE, {
        info: { itemId: ITEM_STRONG_BAIT, itemCount: 1 },
      });
      if (ret?.code === 0 && (ret.data?.ok == null || ret.data.ok === 1)) {
        pending.state = 'sync';
        pending.deadline = Date.now() + SYNC_MS;
      }
    } finally {
      if (pending.state === 'sending') {
        pending.state = 'blocked';
        this.#env.log.warn('strong-bait: use rejected or unconfirmed; stopped for this match.');
      }
    }
    return CHECK_MS;
  }
}
