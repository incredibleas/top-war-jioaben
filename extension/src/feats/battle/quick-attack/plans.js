/** 将面板选择归一为真实出兵计划；未知值回落对应槽位的默认编队。 */
export function normalizeCastleQuickAttackPlan(value, fallbackIndex) {
  if (value === 'minimal' || value === 'auto') return value;
  var match = /^preset:([1-8])$/.exec(String(value || ''));
  return match ? 'preset:' + match[1] : 'preset:' + fallbackIndex;
}

/** 把一个或三个配置值转换为 attackFlow 使用的逐波计划。 */
export function buildButtonPlanList(values) {
  return values.map(function (value) {
    if (value === 'minimal') return { kind: 'minimal' };
    if (value === 'auto') return { kind: 'auto' };
    return { kind: 'preset', index: parseInt(value.slice(7), 10) };
  });
}
