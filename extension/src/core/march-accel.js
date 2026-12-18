// 花车与空投共用选物规则，各自保存策略。旧布尔开关不授权消耗道具。
export function accelOptions() {
  return [
    { value: 0, label: '不使用加速' },
    { value: 1, label: '优先大加速' },
    { value: 2, label: '优先小加速' },
  ];
}

export function normalizeAccelMode(value) {
  if (value === 1 || value === '1') return 1;
  if (value === 2 || value === '2') return 2;
  return 0;
}

// 大加速优先沿用原算法：小加速一次能达标时省下大加速。每次按最新剩余时间和库存重选。
export function nextAccelItem(remain, target, hasNormal, hasAdvanced, mode) {
  if (!normalizeAccelMode(mode) || !(target > 0) || !(remain > target)) return 0;
  if (hasNormal && (+mode === 2 || !hasAdvanced || remain * 0.75 <= target)) return 'normal';
  return hasAdvanced ? 'advanced' : 0;
}
