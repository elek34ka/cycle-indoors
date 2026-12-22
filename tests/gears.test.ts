// The gear arithmetic. A mistake here still gives gears, just wrong ones, and
// a rider would only feel it on a real trainer.
const {
  GEAR_COUNT, GEAR_RATIOS, SIM_CRR, SIM_CW, brakeGrade, flywheelSpeed, nearestGear, realRatio,
} = await import('../src/session/gears');
const { G } = await import('../src/devices/physics');
const { check, near, report, suite } = await import('./harness');

const MASS = 83;
const v = (real: number, rpm = 90) => flywheelSpeed(rpm, real, 2096);
const R5017 = 50 / 17;

suite('the gears', () => {
  check('24 of them', GEAR_RATIOS.length === GEAR_COUNT && GEAR_COUNT === 24);
  near('the easiest', GEAR_RATIOS[0], 0.75, 1e-9);
  near('the hardest', GEAR_RATIOS[23], 5.5, 1e-9);
  check('50/17 starts in 17', nearestGear(R5017) === 17);
  check('34/17 starts in 12', nearestGear(2) === 12);
  check('34/34 starts in 4', nearestGear(1) === 4);
  check('beyond either end is the end', nearestGear(0.4) === 1 && nearestGear(6.7) === 24);
  check('34/34 is a ratio of 1', realRatio(34, 34) === 1);
  check('a missing or impossible count is no ratio',
    realRatio(null, 17) === undefined && realRatio(50, null) === undefined && realRatio(50, 5) === undefined);
});

suite('the gradient sent', () => {
  for (const g of [-5, 0, 7.3]) near(`the real gear itself gets the road's ${g}%`, brakeGrade(g, 2, 2, 8, MASS), g, 1e-9);
  near('flat, 3.89 on 50/17', brakeGrade(0, 3.89, R5017, v(R5017), MASS), 3.7, 0.1);
  near('8%, 0.75 on 50/17', brakeGrade(8, 0.75, R5017, v(R5017), MASS), -0.9, 0.1);
  near('8%, 1.5 on 50/17', brakeGrade(8, 1.5, R5017, v(R5017), MASS), 1.6, 0.1);
  near('flat, 1.94 on 50/17', brakeGrade(0, 1.94, R5017, v(R5017), MASS), -2.0, 0.1);
  near('flat, 1.94 on 34/34', brakeGrade(0, 1.94, 1, v(1), MASS), 2.3, 0.1);
  check('never above 25%', brakeGrade(10, 5.5, 1, v(1), MASS) === 25);
  check('never below -20%', brakeGrade(-20, 5.5, 1, 0, MASS) === -20);
});

suite('the power at the crank is the virtual bike\'s', () => {
  // what the trainer works out from what it is sent, at the flywheel's speed
  const force = (grade: number, speed: number) => MASS * G * (grade / 100 + SIM_CRR) + 0.5 * SIM_CW * speed * speed;
  for (const real of [1, 2, R5017]) {
    for (const [road, gear, rpm] of [[0, 12, 85], [6, 5, 70], [3, 10, 95], [-2, 14, 90]]) {
      const ratio = GEAR_RATIOS[gear - 1];
      const flywheel = v(real, rpm);
      const road_v = v(ratio, rpm);
      near(`gear ${gear} at ${road}% on ${real.toFixed(2)}`,
        force(brakeGrade(road, ratio, real, flywheel, MASS), flywheel) * flywheel, force(road, road_v) * road_v, 0.01);
    }
  }
});

report();
