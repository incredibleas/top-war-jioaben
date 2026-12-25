// 秘境异能兽只使用 21525 快照内已有属性排序，不为退场额外查询。
export const PET_ARMIES = ['sea', 'land', 'air'];

export function sanitizePetArmyOrder(values) {
  const input = Array.isArray(values) ? values : [];
  return [...new Set([...input, ...PET_ARMIES].filter((army) => PET_ARMIES.includes(army)))];
}

function buffParts(value) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id < 520010 || id > 520073) return null;
  const code = id - 520000;
  return { group: Math.floor(code / 10), army: code % 10 };
}

function armyIndex(army, order) {
  if (army === 1) return order.indexOf('land');
  if (army === 2) return order.indexOf('sea');
  if (army === 3) return order.indexOf('air');
  return order.length;
}

function subArmyCounts(baseBuff, order, damageOnly) {
  const entries = (Array.isArray(baseBuff) ? baseBuff : []).map(buffParts);
  const usedAll = new Set();
  return order.map((name) => {
    const army = name === 'land' ? 1 : name === 'sea' ? 2 : 3;
    let count = 0;
    entries.forEach((parts, index) => {
      if (!parts) return;
      const useful = damageOnly
        ? parts.group === 1 || parts.group === 2
        : [1, 2, 4, 5, 6, 7].includes(parts.group);
      if (!useful) return;
      if (parts.army === army) count++;
      else if (parts.army === 0 && !usedAll.has(index)) {
        // 全军词条只给最靠前的一个偏好军种计一次，不能在后续军种重复加分。
        usedAll.add(index);
        count++;
      }
    });
    return count;
  });
}

function compareNumbers(a, b) {
  return a === b ? 0 : a > b ? -1 : 1;
}

function compareArrays(a, b) {
  for (let i = 0; i < a.length; i++) {
    const diff = compareNumbers(a[i], b[i]);
    if (diff) return diff;
  }
  return 0;
}

export function sortPetsForExit(rows, armyOrder) {
  const order = sanitizePetArmyOrder(armyOrder);
  return rows
    .map((pet, index) => {
      const main = buffParts(pet.mainBuff);
      const core = main?.group === 3 ? 0 : main?.group === 1 ? 1 : main?.group === 2 ? 2 : 3;
      const mainScope = main && main.group >= 4 && main.group <= 7 ? (main.army === 0 ? 0 : 1) : 2;
      return {
        pet,
        index,
        core,
        coreArmy: core < 3 ? armyIndex(main.army, order) : 0,
        damageSubs: subArmyCounts(pet.baseBuff, order, true),
        mainScope,
        armySubs: subArmyCounts(pet.baseBuff, order, false),
        potential: Number.isFinite(Number(pet.potential)) ? Number(pet.potential) : -1,
      };
    })
    .sort(
      (a, b) =>
        compareNumbers(a.pet.quality, b.pet.quality) ||
        compareNumbers(a.core, b.core) * -1 ||
        (a.core < 3 ? compareNumbers(a.coreArmy, b.coreArmy) * -1 : 0) ||
        compareArrays(a.damageSubs, b.damageSubs) ||
        compareNumbers(a.mainScope, b.mainScope) * -1 ||
        compareArrays(a.armySubs, b.armySubs) ||
        compareNumbers(a.potential, b.potential) ||
        a.index - b.index,
    )
    .map(({ pet }) => pet);
}
