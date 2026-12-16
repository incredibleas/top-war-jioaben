/**
 * 账号级配装租约协调器。
 *
 * 强化部件是账号全局状态，英雄技能组也是英雄级共享状态，不能由各 feat 各自切换、各自恢复：
 * 两支队伍重叠在途时，先回城的一支若直接恢复，会破坏仍在外行军的配装。本模块因此把一次派兵拆成：
 *   ① prepare：记录原配置、切到目标配置，并持有临时引用；
 *   ② commit ：902 被服务器接受后，把临时引用绑定到真实 marchId；
 *   ③ release：对应行军回城或对账确认消失后释放引用，最后一个引用才恢复原配置。
 *
 * 状态写入 storage.data，刷新页面后可由 856 行军列表继续对账。所有突变还会进入同一 Promise 队列，
 * 防止战争之源和自动打野同时 prepare 时交叉读写全局套装。
 */

/** 沿用战争之源首版存储键，避免升级后丢失尚未释放的旧租约。 */
export const LOADOUT_STATE_NAME = 'sourceOfWar.loadout';
/** 战争之源启用英雄配装时固定切到技能组 2；自动打野通过 manageHeroSkills=false 跳过此步骤。 */
const TARGET_SKILLS_INDEX = 2;

/**
 * 恢复失败后的重试退避（毫秒，按失败次数取值）。
 * 服务器持续拒绝恢复时若每次都立即重试，会导致「每次刷新都重发同一批英雄切组并连弹参数错误」；
 * 这里把重试间隔逐级拉长，超过最后一档改为每天最多一次。
 */
const RELEASE_BACKOFF_MS = [
  60 * 1000,
  2 * 60 * 1000,
  5 * 60 * 1000,
  15 * 60 * 1000,
  30 * 60 * 1000,
];
/** 连续失败次数超过退避档位后，改为 24 小时才重试一次。 */
const RELEASE_GIVEUP_MS = 24 * 60 * 60 * 1000;
/** releaseRecord 因退避窗口主动跳过的状态值：调用方据此区分「主动延后」与「真的还在挂起」。 */
const STATUS_RELEASE_BACKOFF = 'release-backoff';

/** 将预设中的英雄对象或数字 ID 归一为去重后的正整数列表。 */
function uniqHeroIds(list) {
  const out = [];
  for (let i = 0; i < (list || []).length; i++) {
    const value = list[i];
    const id =
      Number(
        value && typeof value === 'object'
          ? value.heroId != null
            ? value.heroId
            : value.id
          : value,
      ) | 0;
    if (id && out.indexOf(id) < 0) out.push(id);
  }
  return out;
}

/**
 * 持久状态分为两阶段引用：
 * - preparations：已完成切装、尚未绑定 marchId 的临时事务；
 * - leases：已绑定 marchId 的在途租约；
 * - heroes：heroId → { original, refs }，记录原技能组及占用者；
 * - component：{ original, target, refs }，一个账号同一时刻只允许一个目标套装 epoch。
 */
function emptyState() {
  return { version: 2, seq: 0, preparations: {}, leases: {}, heroes: {}, component: null };
}

/**
 * v1 在途记录必须继续按当时捕获的 original 恢复。迁移只补齐 v2 字段，不把旧恢复值改成
 * 新配置的固定默认值；这样刷新升级不会改变已经出发队伍的释放语义。
 */
function migrateState(saved) {
  if (!saved || typeof saved !== 'object') return emptyState();
  if (saved.version !== 1 && saved.version !== 2) return emptyState();
  saved.preparations = saved.preparations || {};
  saved.leases = saved.leases || {};
  saved.heroes = saved.heroes || {};
  Object.keys(saved.heroes).forEach(function (key) {
    const entry = saved.heroes[key];
    if (entry.restore == null) entry.restore = entry.original;
    if (entry.target == null) entry.target = TARGET_SKILLS_INDEX;
  });
  if (saved.component) {
    if (saved.component.restore == null) saved.component.restore = saved.component.original;
  }
  saved.version = 2;
  saved.seq = saved.seq | 0;
  return saved;
}

/**
 * 严格编排 prepare → 902 → commit → 业务计数。
 * prepare 未确认时绝不发兵；902 抛错或被服务器拒绝时统一 rollback，避免留下已切换但无行军占用的配置。
 */
export async function executePreparedAttack(deps, prepareOptions) {
  const prepared = await deps.coordinator.prepare(prepareOptions);
  if (!prepared.confirmed) return { status: 'prepare-failed', prepared: prepared };
  let sent;
  try {
    sent = await deps.send();
  } catch (error) {
    const rollback = await deps.coordinator.rollback(prepared.txId);
    return { status: 'send-error', prepared: prepared, rollback: rollback, error: error };
  }
  const ret = sent && sent.ret ? sent.ret : sent;
  if (!ret || !ret.ok) {
    const rollback = await deps.coordinator.rollback(prepared.txId);
    return { status: 'rejected', prepared: prepared, rollback: rollback, ret: ret || null };
  }
  const marchId = await deps.resolveMarchId(ret, sent);
  const committed = await deps.coordinator.commit(prepared.txId, marchId);
  if (!committed.ok)
    return { status: 'commit-failed', prepared: prepared, committed: committed, ret: ret };
  deps.onCommitted();
  return {
    status: 'accepted',
    prepared: prepared,
    committed: committed,
    ret: ret,
    marchId: marchId,
  };
}

/**
 * 重载后绑定 preparation 时用于核对英雄集合。
 * 部分 856 形态不带 heroIds，此时只能依赖“新 marchId + 类型 + 坐标”匹配，故空 actual 不作为否定证据。
 */
function sameHeroes(actual, wanted) {
  if (!actual || !actual.length) return true;
  if (actual.length !== wanted.length) return false;
  return wanted.every(function (id) {
    return actual.indexOf(id) >= 0;
  });
}

/** 持久化配装租约协调器。依赖均可注入，所有公开突变经单一异步队列串行。 */
export function createLoadoutCoordinator(deps) {
  const store = deps.storage;
  const heroes = deps.heroes;
  const components = deps.components;
  const listMarches = deps.listMarches;
  const now = deps.now || Date.now;
  let state = emptyState();
  let loaded = false;
  let tail = Promise.resolve();

  /**
   * 单一异步写队列。前一项失败不能截断后续恢复任务，因此 fulfilled/rejected 两条链都继续执行 task，
   * tail 自身吞掉异常仅用于维持队列；调用者拿到的 current 仍会保留真实错误。
   */
  function enqueue(task) {
    const current = tail.then(task, task);
    tail = current.catch(function () {});
    return current;
  }

  async function ensureLoaded() {
    if (loaded) return;
    const saved = await store.get(LOADOUT_STATE_NAME);
    const wasV1 = saved && saved.version === 1;
    state = migrateState(saved);
    loaded = true;
    if (wasV1) await persist();
  }

  function persist() {
    return store.set(LOADOUT_STATE_NAME, state);
  }

  /** 恢复失败期间禁止创建新租约，否则“原配置”基线可能取自半恢复状态。 */
  function refsBusy() {
    const preps = Object.keys(state.preparations);
    for (let i = 0; i < preps.length; i++)
      if (state.preparations[preps[i]].releasePending) return true;
    const leases = Object.keys(state.leases);
    for (let i = 0; i < leases.length; i++) if (state.leases[leases[i]].releasePending) return true;
    return false;
  }

  /**
   * 释放 preparation 或 lease 持有的全部引用。
   * 引用数大于 1 时只摘除当前引用；最后一个引用才调用游戏接口恢复 original。
   * 任一恢复未确认便保留记录并标记 releasePending，后续 reconcile 可重试，不能假装已恢复后删账。
   */
  async function releaseRecord(record, key, kind) {
    // 退避窗口内不再重发切组请求：上次恢复已被服务器拒绝，立刻重试只会重复弹错误。
    if (record.releaseNextAt && now() < record.releaseNextAt) {
      return { ok: false, confirmed: false, status: STATUS_RELEASE_BACKOFF };
    }
    let failed = false;
    const ids = uniqHeroIds(record.heroIds);
    for (let i = 0; i < ids.length; i++) {
      const idKey = String(ids[i]);
      const entry = state.heroes[idKey];
      if (!entry || entry.refs.indexOf(key) < 0) continue;
      if (entry.refs.length > 1) {
        entry.refs = entry.refs.filter(function (x) {
          return x !== key;
        });
        await persist();
        continue;
      }
      const result = await heroes.switchTo(
        ids[i],
        entry.restore != null ? entry.restore : entry.original,
      );
      if (!result || !result.confirmed) {
        failed = true;
        continue;
      }
      delete state.heroes[idKey];
      await persist();
    }

    const epoch = state.component;
    if (epoch && epoch.refs.indexOf(key) >= 0) {
      if (epoch.refs.length > 1) {
        epoch.refs = epoch.refs.filter(function (x) {
          return x !== key;
        });
        await persist();
      } else {
        const restored = await components.switchTo(
          epoch.restore != null ? epoch.restore : epoch.original,
        );
        if (restored && restored.confirmed) {
          state.component = null;
          await persist();
        } else failed = true;
      }
    }

    record.releasePending = failed;
    if (failed) {
      const attempts = (record.releaseAttempts || 0) + 1;
      record.releaseAttempts = attempts;
      record.releaseNextAt =
        now() +
        (attempts <= RELEASE_BACKOFF_MS.length
          ? RELEASE_BACKOFF_MS[attempts - 1]
          : RELEASE_GIVEUP_MS);
    } else {
      record.releaseAttempts = 0;
      record.releaseNextAt = 0;
    }
    if (!failed) {
      if (kind === 'preparation') delete state.preparations[record.txId];
      else delete state.leases[String(record.marchId)];
    }
    await persist();
    return { ok: !failed, confirmed: !failed, status: failed ? 'restore-pending' : 'released' };
  }

  /**
   * 创建派兵前的临时事务并切换配置。
   * 不同目标强化部件不能共存：发现已有 epoch 且目标不同就在任何落盘/切装前失败关闭。
   * manageHeroSkills=false 供自动打野使用——heroIds 仍用于重载匹配，但绝不读写英雄技能组。
   */
  async function prepareOne(options) {
    await ensureLoaded();
    if (refsBusy()) return { ok: false, confirmed: false, status: 'restore-pending' };
    const heroIds = uniqHeroIds(options.heroList);
    if (!heroIds.length) return { ok: false, confirmed: false, status: 'no-heroes' };
    const targetComponent = Number.isInteger(options.componentIndex)
      ? options.componentIndex
      : null;
    const restoreComponent = Number.isInteger(options.defaultComponentIndex)
      ? options.defaultComponentIndex
      : null;
    const manageHeroSkills = options.manageHeroSkills !== false;
    const targetSkillGroup = Number.isInteger(options.targetSkillGroup)
      ? options.targetSkillGroup
      : TARGET_SKILLS_INDEX;
    const restoreSkillGroup = Number.isInteger(options.restoreSkillGroup)
      ? options.restoreSkillGroup
      : null;
    if (
      state.component &&
      targetComponent != null &&
      (state.component.target !== targetComponent ||
        (restoreComponent != null &&
          (state.component.restore != null ? state.component.restore : state.component.original) !==
            restoreComponent))
    ) {
      return {
        ok: false,
        confirmed: false,
        status: 'component-conflict',
        activeTarget: state.component.target,
        requestedTarget: targetComponent,
      };
    }
    if (manageHeroSkills) {
      for (let i = 0; i < heroIds.length; i++) {
        const active = state.heroes[String(heroIds[i])];
        if (
          active &&
          (active.target !== targetSkillGroup ||
            (restoreSkillGroup != null &&
              (active.restore != null ? active.restore : active.original) !== restoreSkillGroup))
        ) {
          return {
            ok: false,
            confirmed: false,
            status: 'hero-conflict',
            heroId: heroIds[i],
          };
        }
      }
    }
    const txId = 'tx-' + now() + '-' + ++state.seq;
    const ref = 'p:' + txId;
    const record = {
      txId: txId,
      ref: ref,
      heroIds: heroIds,
      manageHeroSkills: manageHeroSkills,
      targetSkillGroup: targetSkillGroup,
      restoreSkillGroup: restoreSkillGroup,
      target: {
        x: Number(options.target && options.target.x),
        y: Number(options.target && options.target.y),
      },
      marchType: options.marchType | 0,
      requestedComponent: targetComponent,
      defaultComponent: restoreComponent,
      featureId: options.featureId || '',
      beforeIds: (options.beforeIds || []).map(String),
      createdAt: now(),
      releasePending: false,
    };
    state.preparations[txId] = record;
    await persist();

    if (record.manageHeroSkills) {
      for (let i = 0; i < heroIds.length; i++) {
        const id = heroIds[i];
        const idKey = String(id);
        let entry = state.heroes[idKey];
        if (!entry) {
          const original = heroes.current(id);
          if (!Number.isInteger(original) || original < 1) {
            record.releasePending = true;
            await persist();
            await releaseRecord(record, ref, 'preparation');
            return { ok: false, confirmed: false, status: 'hero-unavailable', heroId: id };
          }
          entry = state.heroes[idKey] = {
            original: original,
            target: targetSkillGroup,
            restore: restoreSkillGroup != null ? restoreSkillGroup : original,
            refs: [],
          };
        }
        if (entry.refs.indexOf(ref) < 0) entry.refs.push(ref);
        await persist();
        const switched = await heroes.switchTo(id, targetSkillGroup);
        if (!switched || !switched.confirmed) {
          record.releasePending = true;
          await persist();
          const rolled = await releaseRecord(record, ref, 'preparation');
          return {
            ok: false,
            confirmed: false,
            status: 'hero-switch-failed',
            heroId: id,
            rollback: rolled,
          };
        }
      }
    }

    if (targetComponent != null) {
      if (!state.component) {
        // 新 epoch 的第一支队伍负责读取真实原套装；后续同目标队伍只追加引用，不能覆盖 original。
        const current = await components.readCurrent();
        if (!current || !current.confirmed) {
          record.releasePending = true;
          await persist();
          const rolled = await releaseRecord(record, ref, 'preparation');
          // 保留底层 228 读取结果，便于调用方区分网络未就绪、服务器拒绝与响应字段异常。
          return {
            ok: false,
            confirmed: false,
            status: 'component-read-failed',
            cause: current || null,
            rollback: rolled,
          };
        }
        state.component = {
          original: current.index,
          target: targetComponent,
          restore: restoreComponent != null ? restoreComponent : current.index,
          refs: [ref],
        };
        await persist();
        const switched = await components.switchTo(targetComponent);
        if (!switched || !switched.confirmed) {
          record.releasePending = true;
          await persist();
          const rolled = await releaseRecord(record, ref, 'preparation');
          return {
            ok: false,
            confirmed: false,
            status: 'component-switch-failed',
            rollback: rolled,
          };
        }
      } else {
        if (state.component.refs.indexOf(ref) < 0) state.component.refs.push(ref);
        await persist();
        const kept = await components.switchTo(state.component.target);
        if (!kept || !kept.confirmed) {
          record.releasePending = true;
          await persist();
          const rolled = await releaseRecord(record, ref, 'preparation');
          return {
            ok: false,
            confirmed: false,
            status: 'component-reuse-failed',
            rollback: rolled,
          };
        }
      }
    }
    return {
      ok: true,
      confirmed: true,
      status: 'prepared',
      txId: txId,
      targetComponent: state.component && state.component.target,
    };
  }

  /** 902 成功后把所有资源上的临时 p:tx 引用原子替换为稳定 marchId 引用。 */
  function replaceRef(oldRef, newRef) {
    const heroKeys = Object.keys(state.heroes);
    for (let i = 0; i < heroKeys.length; i++) {
      const refs = state.heroes[heroKeys[i]].refs;
      const at = refs.indexOf(oldRef);
      if (at >= 0) refs[at] = newRef;
    }
    if (state.component) {
      const at = state.component.refs.indexOf(oldRef);
      if (at >= 0) state.component.refs[at] = newRef;
    }
  }

  /**
   * 将临时事务提交为在途租约。
   * 某些 902 回执不带 marchId，此时保留 dispatched preparation，等待 reconcile 从 856 唯一反查绑定。
   */
  async function commitOne(txId, marchId) {
    await ensureLoaded();
    const record = state.preparations[String(txId)];
    if (!record) return { ok: false, confirmed: false, status: 'missing-preparation' };
    if (marchId == null || marchId === '') {
      record.dispatched = true;
      await persist();
      return { ok: true, confirmed: false, status: 'binding-pending', txId: record.txId };
    }
    const id = String(marchId);
    if (state.leases[id])
      return { ok: false, confirmed: false, status: 'duplicate-march', marchId: id };
    replaceRef(record.ref, id);
    delete state.preparations[record.txId];
    record.marchId = id;
    record.ref = id;
    record.committedAt = now();
    state.leases[id] = record;
    await persist();
    return { ok: true, confirmed: true, status: 'committed', marchId: id };
  }

  /**
   * 反查只接受 902 前不存在、且类型/坐标/英雄均吻合的行军；beforeIds 防止误绑同坐标已有队伍。
   */
  function matches(record, marchInfo) {
    if (!marchInfo || !marchInfo.id || (marchInfo.type | 0) !== (record.marchType | 0))
      return false;
    if (record.beforeIds.indexOf(String(marchInfo.id)) >= 0) return false;
    if (
      !marchInfo.target ||
      Number(marchInfo.target.x) !== record.target.x ||
      Number(marchInfo.target.y) !== record.target.y
    )
      return false;
    return sameHeroes(marchInfo.heroIds, record.heroIds);
  }

  /**
   * 用权威行军列表修复刷新、漏 push 和恢复失败后的持久状态：
   * - preparation 唯一命中时补绑 marchId；未发兵且无匹配时直接回滚；多匹配则保留等待，绝不猜测；
   * - lease 对应行军已消失时视为回城，释放其配装引用；
   * - 856 不可用时返回未确认，不以空列表误判所有队伍都已回城。
   */
  async function reconcileOne() {
    await ensureLoaded();
    const marches = await listMarches();
    if (marches === null) return { ok: false, confirmed: false, status: 'marches-unavailable' };
    const byId = {};
    for (let i = 0; i < marches.length; i++) byId[String(marches[i].id)] = marches[i];
    const prepIds = Object.keys(state.preparations);
    let bound = 0;
    let released = 0;
    let pending = 0;
    for (let i = 0; i < prepIds.length; i++) {
      const record = state.preparations[prepIds[i]];
      if (record.releasePending) {
        const done = await releaseRecord(record, record.ref, 'preparation');
        if (done.confirmed) released++;
        else if (done.status !== STATUS_RELEASE_BACKOFF) pending++;
        continue;
      }
      const candidates = marches.filter(function (m) {
        return matches(record, m);
      });
      if (candidates.length === 1) {
        await commitOne(record.txId, candidates[0].id);
        bound++;
      } else if (candidates.length === 0 && !record.dispatched) {
        const done = await releaseRecord(record, record.ref, 'preparation');
        if (done.confirmed) released++;
        else if (done.status !== STATUS_RELEASE_BACKOFF) pending++;
      } else pending++;
    }
    const leaseIds = Object.keys(state.leases);
    for (let i = 0; i < leaseIds.length; i++) {
      const lease = state.leases[leaseIds[i]];
      if (!byId[leaseIds[i]] || lease.releasePending) {
        const done = await releaseRecord(lease, leaseIds[i], 'lease');
        if (done.confirmed) released++;
        else if (done.status !== STATUS_RELEASE_BACKOFF) pending++;
      }
    }
    return {
      ok: pending === 0,
      confirmed: true,
      status: pending ? 'pending' : 'reconciled',
      bound: bound,
      released: released,
      pending: pending,
    };
  }

  // 对外只暴露排队后的突变方法，调用方不能绕过串行队列直接修改租约状态。
  return {
    prepare: function (options) {
      return enqueue(function () {
        return prepareOne(options || {});
      });
    },
    commit: function (txId, marchId) {
      return enqueue(function () {
        return commitOne(txId, marchId);
      });
    },
    rollback: function (txId) {
      return enqueue(async function () {
        await ensureLoaded();
        const record = state.preparations[String(txId)];
        if (!record) return { ok: true, confirmed: true, status: 'absent' };
        record.releasePending = true;
        await persist();
        return releaseRecord(record, record.ref, 'preparation');
      });
    },
    onHomeReturn: function (marchId) {
      return enqueue(async function () {
        await ensureLoaded();
        const id = String(marchId);
        const record = state.leases[id];
        if (!record) return { ok: true, confirmed: true, status: 'untracked' };
        record.releasePending = true;
        await persist();
        return releaseRecord(record, id, 'lease');
      });
    },
    reconcile: function () {
      return enqueue(reconcileOne);
    },
    snapshot: function () {
      return state;
    },
  };
}

/**
 * feat 装配顺序不固定：自动打野可能先提供 storage/components，战争之源稍后才提供 heroes。
 * 因此单例内部通过 sharedDeps 惰性转发依赖，而不是在第一次创建时永久捕获一份不完整对象。
 */
const sharedDeps = {};
let sharedCoordinator = null;
/** 回城事件是全局流，只订阅一次；重复订阅会对同一 marchId 重复释放。 */
let sharedHomeSubscribed = false;

/**
 * 获取进程内唯一的账号级协调器。
 * 各调用方只补充自己拥有的依赖；双方最终操作同一内存状态、同一写队列和同一持久存储。
 */
export function getSharedLoadoutCoordinator(deps) {
  deps = deps || {};
  Object.keys(deps).forEach(function (key) {
    if (key !== 'subscribeHome') sharedDeps[key] = deps[key];
  });
  if (!sharedCoordinator) {
    sharedCoordinator = createLoadoutCoordinator({
      storage: {
        get: function (name) {
          return sharedDeps.storage.get(name);
        },
        set: function (name, value) {
          return sharedDeps.storage.set(name, value);
        },
      },
      heroes: {
        current: function (heroId) {
          return sharedDeps.heroes.current(heroId);
        },
        switchTo: function (heroId, index) {
          return sharedDeps.heroes.switchTo(heroId, index);
        },
      },
      components: {
        readCurrent: function () {
          return sharedDeps.components.readCurrent();
        },
        switchTo: function (index) {
          return sharedDeps.components.switchTo(index);
        },
      },
      listMarches: function () {
        return sharedDeps.listMarches();
      },
    });
  }
  if (!sharedHomeSubscribed && typeof deps.subscribeHome === 'function') {
    sharedHomeSubscribed = true;
    deps.subscribeHome(function (m) {
      if (m && m.id != null) sharedCoordinator.onHomeReturn(String(m.id));
    });
  }
  return sharedCoordinator;
}
