import { gameData } from '../../../core/game-api.js';
import { storage } from '../../../core/storage.js';
import { STORAGE_ROOT } from '../../../core/constants.js';

// 同一账号全天共用一份记录。轮次不参与日界，只有已确认生成的行军才传入 march。
export async function dailyCounts(march) {
  const uid = gameData.myUidStr();
  const day = gameData.serverDayStartMs();
  const locks = globalThis.navigator?.locks;
  if (!uid || !day || !locks) return null;
  const key = `${STORAGE_ROOT}.u${uid}.airdropSupply`;
  const current = () => gameData.myUidStr() === uid && gameData.serverDayStartMs() === day;
  return locks.request(key, async () => {
    const saved = await storage.getRaw(key);
    if (!current() || saved?.day > day) return null;
    const state = saved?.day === day ? saved : { day, normal: 0, gold: 0, ids: [] };
    let changed = state !== saved;
    if (march) {
      const { id, kind } = march;
      if (march.uid !== uid || march.day !== day || !id || !['normal', 'gold'].includes(kind)) {
        return null;
      }
      if (!state.ids.includes(String(id))) {
        state.ids.push(String(id));
        state[kind]++;
        changed = true;
      }
    }
    if (changed) {
      await storage.setRaw(key, state);
      const written = await storage.getRaw(key);
      if (!current() || written?.day !== day || written.ids.length !== state.ids.length)
        return null;
    }
    return { uid, day, normal: state.normal, gold: state.gold };
  });
}
