import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  sanitizePetArmyOrder,
  sortPetsForExit,
} from '../../extension/src/feats/activity/secret-realm/leave-pets.js';

const pet = (id, mainBuff, baseBuff = [], quality = 4, potential = 7000) => ({
  id,
  quality,
  mainBuff,
  baseBuff,
  potential,
});
const ids = (rows, order = ['sea', 'land', 'air']) =>
  sortPetsForExit(rows, order).map((row) => row.id);

test('配置去重并补齐三军种，非法值不破坏默认顺序', () => {
  assert.deepEqual(sanitizePetArmyOrder(['air', 'air', 'bad', 'land']), ['air', 'land', 'sea']);
  assert.deepEqual(sanitizePetArmyOrder(null), ['sea', 'land', 'air']);
});

test('品质优先；核心主属性防御、增伤、减伤，再按设置军种排序', () => {
  const rows = [
    pet('蓝海军防', 520032, [], 3),
    pet('紫海军减', 520022),
    pet('紫空军增', 520013),
    pet('紫陆军增', 520011),
    pet('紫海军增', 520012),
    pet('紫陆军防', 520031),
    pet('紫海军防', 520032),
  ];
  assert.deepEqual(ids(rows), [
    '紫海军防',
    '紫陆军防',
    '紫海军增',
    '紫陆军增',
    '紫空军增',
    '紫海军减',
    '蓝海军防',
  ]);
});

test('优质增减副属性先于全军攻生主属性，全军词条不重复计数', () => {
  const rows = [
    pet('全军攻无增减', 520040, [520120, 520121, 520122]),
    pet('单军攻有增减', 520041, [520012, 520013, 520023]),
    pet('全军词条', 520041, [520010, 520121, 520122]),
    pet('海陆词条', 520041, [520012, 520021, 520123]),
  ];
  assert.deepEqual(ids(rows), ['海陆词条', '单军攻有增减', '全军词条', '全军攻无增减']);
});

test('增减相同时全军攻生优先，再比军种副属性、资质和原背包顺序', () => {
  const rows = [
    pet('单军少副', 520041, [520022, 520023, 520123], 4, 9999),
    pet('单军高资', 520041, [520022, 520021, 520120], 4, 8000),
    pet('单军低资', 520041, [520022, 520021, 520120], 4, 7000),
    pet('全军同副', 520040, [520022, 520021, 520120], 4, 1),
    pet('稳定一', 520040, [520022, 520021, 520120], 4, 8000),
    pet('稳定二', 520040, [520022, 520021, 520120], 4, 8000),
  ];
  assert.deepEqual(ids(rows), ['稳定一', '稳定二', '全军同副', '单军高资', '单军低资', '单军少副']);
});

test('未知属性仍可补位，缺失属性按零计数且不丢宠物', () => {
  const rows = [pet('未知', 999, null, 4), pet('陆防', 520031, undefined, 4)];
  assert.deepEqual(ids(rows), ['陆防', '未知']);
});
