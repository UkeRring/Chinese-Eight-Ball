import { BilliardPhysicsEngine } from './physics/index.js';
import { CHINESE_8_BALL_TABLE } from './config/tableConfig.js';

const engine = new BilliardPhysicsEngine(CHINESE_8_BALL_TABLE);
console.log('[BilliardPhysicsEngine] Phase 1 initialized:', {
  table: CHINESE_8_BALL_TABLE.name,
  pockets: engine.geometry.pockets.length,
  cushions: engine.geometry.cushions.length,
  jaws: engine.geometry.jaws.length,
});
