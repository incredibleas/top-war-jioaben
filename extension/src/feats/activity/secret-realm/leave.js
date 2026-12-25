import { createCycle } from '../../../core/cycle.js';
import {
  CMD_BAG_GET_SET,
  CMD_LEAVE_AREA,
  PAB_SHOP,
  ST_BOSS_DEAD_END,
  TABLE_BEAST,
} from './constants.js';
import { goalComplete } from './pilot-select.js';
import { sortPetsForExit } from './leave-pets.js';

const WATCH_MS = 1000;
const IDLE_MS = 30000;
const RETRY_MS = 10000;
const ID_TEXT = /^-?[1-9]\d*$/;

// 同场的在途闩、发包间隔和成功状态不随引擎重建清空。
let lastAttempt = null;

function ms(v) {
  return Number(v?.toNumber ? v.toNumber() : v);
}

function accepted(ret) {
  return ret?.code === 0 && ret.data?.ok === 1;
}

export class LeaveEngine {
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
      fallback: IDLE_MS,
      log: env.log,
      label: 'leave',
    });
    this.kick();
  }

  stop() {
    this.#cycle?.dispose();
    this.#cycle = null;
  }

  kick() {
    this.#cycle?.kick();
  }

  #context(checkTrigger) {
    const env = this.#env;
    if (!this.#cycle || !env.alive() || !env.realmActive()) return null;
    const cfg = env.cfg();
    if (cfg.leave?.enabled !== true) return null;
    const secret = env.secret;
    const base = secret.getRoomBaseInfo();
    const begin = ms(base?.fightBeginTime);
    const now = Date.now();
    if (!Number.isSafeInteger(begin) || begin <= 1e11 || begin > now) return null;
    const { selfUid: uid } = secret.teamContext();
    const leader = secret.uidText(base.leaderUid);
    if (!ID_TEXT.test(uid) || !ID_TEXT.test(leader)) return null;

    const end = ms(base.fightEndTime);
    if (checkTrigger && !(Number.isSafeInteger(end) && end > begin && now >= end)) {
      if (!env.floorBought(begin)) return null;
      const { goal } = cfg.drive;
      const bosses = goal === 'rank' ? secret.getBossBaseInfo() : null;
      const boss30 =
        goal === 'full'
          ? env.bigBossEnded()
          : Array.isArray(bosses) && bosses.some((s) => Number(s?.state) === ST_BOSS_DEAD_END);
      const beastsFull = goal === 'full' && boss30 && env.petPackFull();
      if (!goalComplete({ goal, pieceShop: true, boss30, beastsFull })) return null;
      if (uid === leader) {
        const arrived = secret.getNMarchState()?.ARRIVED;
        if (
          arrived == null ||
          Number(base.pointType) !== PAB_SHOP ||
          Number(base.marchState) !== Number(arrived) ||
          !secret.teamIsMooring()
        )
          return null;
      }
    }
    return { cfg, uid, leader, key: `${begin}/${secret.uidText(base.teamId)}/${uid}` };
  }

  #choosePets() {
    const env = this.#env;
    const capacity = env.secret.petPackCapacity();
    const pets = env.secret.getRoomBagPets();
    if (!Number.isSafeInteger(capacity) || capacity <= 0 || !Array.isArray(pets)) return null;
    const rows = [];
    const ids = new Set();
    for (const pet of pets) {
      const id = pet && env.secret.uidText(pet.id);
      if (
        !ID_TEXT.test(id) ||
        (typeof pet.id === 'number' && !Number.isSafeInteger(pet.id)) ||
        ids.has(id) ||
        !(pet.cfgId > 0)
      )
        return null;
      const raw = env.l10n.tableRow(TABLE_BEAST, pet.cfgId)?.quality;
      const quality = raw == null || raw === '' ? NaN : Number(raw);
      if (!Number.isSafeInteger(quality) || quality <= 0) return null;
      ids.add(id);
      rows.push({
        id: pet.id,
        quality,
        mainBuff: pet.mainBuff,
        baseBuff: pet.baseBuff,
        potential: pet.potential,
      });
    }
    // 未开智能筛选保持旧口径；同品质稳定排序保留背包顺序，并保留原始 Int64 供 protobuf 编码。
    const sorted = env.cfg().leave?.smart
      ? sortPetsForExit(rows, env.cfg().leave.armyOrder)
      : rows.sort((a, b) => b.quality - a.quality);
    return sorted.slice(0, capacity).map((p) => p.id);
  }

  #stillCurrent(original, checkTrigger) {
    const current = this.#context(checkTrigger);
    return (
      current?.key === original.key &&
      current.leader === original.leader &&
      current.cfg === original.cfg
    );
  }

  async #tick() {
    const env = this.#env;
    if (!env.realmActive() || env.cfg().leave?.enabled !== true) return IDLE_MS;
    const ctx = this.#context(true);
    if (!ctx || lastAttempt?.busy) return WATCH_MS;
    if (lastAttempt?.key === ctx.key && (lastAttempt.done || Date.now() < lastAttempt.retryAt))
      return WATCH_MS;
    const secret = env.secret;
    if (secret.isSecretSending(CMD_BAG_GET_SET) || secret.isSecretSending(CMD_LEAVE_AREA))
      return WATCH_MS;
    const quit = secret.fightQuitAction();
    if (!quit) return WATCH_MS;
    const uuIds = this.#choosePets();
    if (uuIds === null) return WATCH_MS;

    const attempt = { key: ctx.key, busy: true, done: false, retryAt: 0 };
    lastAttempt = attempt;
    try {
      const bag = await secret.sendSecret(CMD_BAG_GET_SET, { itemIds: [], uuIds });
      if (
        !accepted(bag) ||
        !this.#stillCurrent(ctx, true) ||
        secret.isSecretSending(CMD_LEAVE_AREA)
      )
        return WATCH_MS;
      const leave = await secret.sendSecret(CMD_LEAVE_AREA, { uid: ctx.uid });
      if (!accepted(leave)) return WATCH_MS;
      attempt.done = true;
      if (this.#stillCurrent(ctx, false)) quit();
    } finally {
      attempt.busy = false;
      attempt.retryAt = Date.now() + RETRY_MS;
    }
    return WATCH_MS;
  }
}
