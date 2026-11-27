import { parseData } from './util.js';

export const CMD_CHANGE_COMPONENT_LOADOUT = 227;
export const CMD_GET_COMPONENT_LOADOUT = 228;

/** 强化部件套装权威读写原语。所有读写共用一条串行队列，任何无法确认的切换均失败关闭。 */
export function createComponentLoadout(deps) {
  const send = deps.send;
  let tail = Promise.resolve();

  function enqueue(task) {
    const current = tail.then(task, task);
    tail = current.catch(function () {});
    return current;
  }

  async function readOne() {
    let ret;
    try {
      ret = await send(CMD_GET_COMPONENT_LOADOUT, {});
    } catch (error) {
      return { ok: false, confirmed: false, status: 'unavailable', index: null, error: error };
    }
    if (!ret || !ret.ok) {
      return { ok: false, confirmed: false, status: 'rejected', index: null, ret: ret || null };
    }
    const data = parseData(ret.data);
    const index = data && Number(data.nowIdx);
    if (!Number.isInteger(index) || index < 0 || index > 3) {
      return { ok: false, confirmed: false, status: 'unknown', index: null, ret: ret };
    }
    return {
      ok: true,
      confirmed: true,
      status: 'confirmed',
      index: index,
      armyEquips: data.armyEquips,
      ret: ret,
    };
  }

  function readCurrent() {
    return enqueue(readOne);
  }

  function switchTo(index) {
    index = Number(index);
    return enqueue(async function () {
      if (!Number.isInteger(index) || index < 0 || index > 3) {
        return { ok: false, confirmed: false, status: 'invalid', index: null, target: index };
      }
      const before = await readOne();
      if (!before.confirmed) return Object.assign({ target: index, phase: 'read' }, before);
      if (before.index === index) {
        return {
          ok: true,
          confirmed: true,
          status: 'confirmed',
          via: 'current',
          previous: before.index,
          index: index,
        };
      }
      let ret;
      try {
        ret = await send(CMD_CHANGE_COMPONENT_LOADOUT, { index: index });
      } catch (error) {
        return {
          ok: false,
          confirmed: false,
          status: 'unavailable',
          previous: before.index,
          index: null,
          target: index,
          error: error,
        };
      }
      if (!ret || !ret.ok) {
        return {
          ok: false,
          confirmed: false,
          status: 'rejected',
          previous: before.index,
          index: null,
          target: index,
          ret: ret || null,
        };
      }
      const data = parseData(ret.data);
      const actual = data && Number(data.newIdx);
      if (!Number.isInteger(actual) || actual !== index) {
        return {
          ok: false,
          confirmed: false,
          status: 'unknown',
          previous: before.index,
          index: Number.isInteger(actual) ? actual : null,
          target: index,
          ret: ret,
        };
      }
      return {
        ok: true,
        confirmed: true,
        status: 'confirmed',
        via: 'response',
        previous: before.index,
        index: actual,
        ret: ret,
      };
    });
  }

  return { readCurrent: readCurrent, switchTo: switchTo };
}
