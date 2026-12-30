import { item } from '../../../core/item.js';
import { dispatch } from './dispatch.js';

export const dispatchDefaults = {
  sendOn: false,
  claimOn: true,
  minGrade: 4,
  anyReward: true,
  sendOrder: [820015, 820016, 2300003, 69359, 69159, 1600029, 62908],
  sendOff: [],
  ticketOn: true,
  ticketLimit: 0,
  diamondOn: false,
  diamondLimit: 0,
  diamondReserve: 0,
  fallback: 'stop',
  timed: false,
  sendTime: '22:00',
};

// secSummary 只在建卡时求值。标题里的计数复用 refreshTexts 的只读格，更新不重建折叠体。
const section =
  '自动发车 <span class="pc-fval pc-fsecsum" data-fid="truckIntercept" data-fkey="sendOn"></span>';

export function dispatchFields(grades) {
  return [
    {
      key: 'sendOn',
      type: 'checkbox',
      label: '启用自动发车',
      secCollapsible: true,
      secCollapsed: true,
      get: () => dispatch.countText(),
    },
    { key: 'claimOn', type: 'checkbox', label: '自动领取到达奖励' },
    {
      key: '_sendStatus',
      type: 'text',
      label: '发车状态',
      multiline: true,
      get: () => dispatch.statusText(),
    },
    {
      key: '_sendStats',
      type: 'text',
      label: '今日统计',
      multiline: true,
      get: () => dispatch.statsText(),
    },
    {
      key: 'minGrade',
      type: 'select',
      label: '最低品级',
      options: Object.entries(grades).map(([value, label]) => ({ value: Number(value), label })),
    },
    { key: 'anyReward', type: 'checkbox', label: '不指定奖励' },
    {
      key: 'sendOrder',
      type: 'dynlist',
      sortable: true,
      checkable: true,
      offKey: 'sendOff',
      label: '发车奖励优先级',
      hint: '勾选目标奖励，拖动或聚焦行按 ↑/↓ 调整顺序，越靠上越优先。',
      showIf: (c) => !c.anyReward,
      resolve: item.sortResolve,
    },
    { key: 'ticketOn', type: 'checkbox', label: '允许使用刷新券' },
    {
      key: 'ticketLimit',
      type: 'number',
      min: 0,
      step: 1,
      label: '每日用券上限（0 不限）',
      showIf: (c) => c.ticketOn,
    },
    { key: 'diamondOn', type: 'checkbox', label: '允许钻石刷新' },
    {
      key: 'diamondLimit',
      type: 'number',
      min: 0,
      step: 1,
      label: '每日钻石上限（0 禁用）',
      showIf: (c) => c.diamondOn,
    },
    {
      key: 'diamondReserve',
      type: 'number',
      min: 0,
      step: 1,
      label: '保留钻石',
      showIf: (c) => c.diamondOn,
    },
    {
      key: 'fallback',
      type: 'select',
      label: '刷新用尽后',
      options: [
        { value: 'stop', label: '停止发车' },
        { value: 'grade', label: '只满足品级即可' },
        { value: 'best', label: '选择当前最优' },
      ],
    },
    { key: 'timed', type: 'checkbox', label: '定时发车（服务器日）' },
    {
      key: 'sendTime',
      type: 'string',
      label: '服务器时间（HH:mm）',
      placeholder: '22:00',
      showIf: (c) => c.timed,
    },
  ].map((field) => ({ ...field, section }));
}
