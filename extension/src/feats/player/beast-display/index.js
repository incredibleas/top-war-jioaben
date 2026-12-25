import { reactor } from '../../../core/reactor.js';
import { game } from '../../../core/game.js';
import { l10n } from '../../../core/game-api.js';
import { createDisplay } from './overlay.js';

let cfg;
let display;
const defaults = { enabled: false, bag: true, field: true, potential: true, main: true, sub: true };

reactor.register({
  id: 'beastDisplay',
  label: '异能兽属性显示',
  storageKey: 'pocketcc.feat.beastDisplay',
  symbols: ['enigmaBeast?', 'tableManager?'],
  places: ['base', 'world'],
  kinds: ['homeland'],
  defaults,
  fields: [
    { key: 'bag', type: 'checkbox', label: '背包' },
    { key: 'field', type: 'checkbox', label: '领域' },
    { key: 'potential', type: 'checkbox', label: '资质' },
    { key: 'main', type: 'checkbox', label: '主属性' },
    { key: 'sub', type: 'checkbox', label: '副属性' },
  ],
  toModuleCfg: (c) => ({ ...defaults, ...c }),
  configure(c) {
    cfg = c;
  },
  run() {
    display = createDisplay(
      window.cc,
      () => cfg,
      () => game.get('EnigmaBeastController')?.default?.getInstance?.(),
      l10n,
    );
    display.start();
  },
  pause() {
    display?.stop();
    display = null;
  },
});
