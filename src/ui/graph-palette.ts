import type { Theme } from '../core/theme';

/**
 * The colours the 2D charts draw with, one set per theme. Zone and gradient
 * colours are not here: they mean the same in both themes.
 *
 * `DARK_GRAPH` is exactly what the charts drew before themes existed, and it
 * is the default of every draw function, so a caller that passes no palette
 * (the saved summary images, the 3D window's profile) stays dark.
 */
export interface GraphPalette {
  // workout graph
  grid: string;
  gridLabel: string;
  /** the FTP line and its label */
  ftpLine: string;
  ftpLabel: string;
  tick: string;
  tickLabel: string;
  /** where the workout ended */
  doneLine: string;
  doneLabel: string;
  cursor: string;
  cursorDot: string;
  targetLine: string;
  targetLabel: string;
  freeFill: string;
  freeHatch: string;
  freeEdge: string;
  currentFreeEdge: string;
  currentEdge: string;
  blockEdge: string;
  powerTrace: string;
  hrTrace: string;
  hoverLine: string;
  tooltipFill: string;
  tooltipBorder: string;
  tooltipText: string;
  // elevation profile
  emptyText: string;
  /** r,g,b of the profile's outline; its alpha varies with what was ridden */
  outlineRgb: string;
  axisLabel: string;
  axisFaint: string;
  readout: string;
  readoutDim: string;
  riderLine: string;
  riderDot: string;
  elevationHoverLine: string;
  hoverRing: string;
  elevationTooltipFill: string;
  // Route smoother chart
  smootherOriginal: string;
  smootherSmoothed: string;
  smootherZero: string;
  smootherLimit: string;
  smootherCursor: string;
  // Power comparison chart; these two match --compare-trainer and --compare-meter
  compareTrainer: string;
  compareMeter: string;
}

export const DARK_GRAPH: Readonly<GraphPalette> = {
  grid: 'rgba(255,255,255,0.07)',
  gridLabel: 'rgba(255,255,255,0.32)',
  ftpLine: 'rgba(240,195,60,0.35)',
  ftpLabel: 'rgba(240,195,60,0.8)',
  tick: 'rgba(255,255,255,0.05)',
  tickLabel: 'rgba(255,255,255,0.3)',
  doneLine: 'rgba(63,192,122,0.6)',
  doneLabel: 'rgba(63,192,122,0.85)',
  cursor: 'rgba(255,255,255,0.75)',
  cursorDot: 'rgba(255,255,255,0.9)',
  targetLine: 'rgba(255,255,255,0.28)',
  targetLabel: 'rgba(255,255,255,0.75)',
  freeFill: 'rgba(120,134,148,0.18)',
  freeHatch: 'rgba(160,174,188,0.3)',
  freeEdge: 'rgba(160,174,188,0.45)',
  currentFreeEdge: 'rgba(255,255,255,0.8)',
  currentEdge: 'rgba(255,255,255,0.9)',
  blockEdge: 'rgba(0,0,0,0.35)',
  powerTrace: 'rgba(255,255,255,0.92)',
  hrTrace: 'rgba(228,86,60,0.8)',
  hoverLine: 'rgba(255,255,255,0.25)',
  tooltipFill: 'rgba(12,16,22,0.92)',
  tooltipBorder: 'rgba(255,255,255,0.14)',
  tooltipText: 'rgba(236,241,247,0.95)',
  emptyText: 'rgba(147,161,180,0.55)',
  outlineRgb: '231,236,243',
  axisLabel: 'rgba(147,161,180,0.7)',
  axisFaint: 'rgba(147,161,180,0.55)',
  readout: 'rgba(231,236,243,0.95)',
  readoutDim: 'rgba(147,161,180,0.9)',
  riderLine: 'rgba(255,255,255,0.8)',
  riderDot: '#fff',
  elevationHoverLine: 'rgba(255,255,255,0.3)',
  hoverRing: '#fff',
  elevationTooltipFill: 'rgba(12,16,22,0.94)',
  smootherOriginal: 'rgba(147,161,180,0.85)',
  smootherSmoothed: '#4da3ff',
  smootherZero: 'rgba(255,255,255,0.18)',
  smootherLimit: 'rgba(240,195,60,0.45)',
  smootherCursor: 'rgba(255,255,255,0.45)',
  compareTrainer: '#4da3ff',
  compareMeter: '#f0963c',
};

/** Dark ink on a light ground, at about the same weight as the dark set.
 *  Starting values: the owner judges them in a browser. */
const INK = '20,26,34';
const MUTED = '75,87,104';
export const LIGHT_GRAPH: Readonly<GraphPalette> = {
  grid: `rgba(${INK},0.09)`,
  gridLabel: `rgba(${INK},0.55)`,
  ftpLine: 'rgba(163,111,0,0.45)',
  ftpLabel: 'rgba(138,93,0,0.95)',
  tick: `rgba(${INK},0.06)`,
  tickLabel: `rgba(${INK},0.5)`,
  doneLine: 'rgba(23,122,67,0.7)',
  doneLabel: 'rgba(23,122,67,0.95)',
  cursor: `rgba(${INK},0.75)`,
  cursorDot: `rgba(${INK},0.9)`,
  targetLine: `rgba(${INK},0.35)`,
  targetLabel: `rgba(${INK},0.8)`,
  freeFill: 'rgba(90,102,118,0.12)',
  freeHatch: 'rgba(90,102,118,0.3)',
  freeEdge: 'rgba(90,102,118,0.5)',
  currentFreeEdge: `rgba(${INK},0.8)`,
  currentEdge: `rgba(${INK},0.85)`,
  blockEdge: 'rgba(0,0,0,0.25)',
  powerTrace: `rgba(${INK},0.9)`,
  hrTrace: 'rgba(196,57,31,0.85)',
  hoverLine: `rgba(${INK},0.3)`,
  tooltipFill: 'rgba(255,255,255,0.96)',
  tooltipBorder: `rgba(${INK},0.18)`,
  tooltipText: `rgba(${INK},0.95)`,
  emptyText: `rgba(${MUTED},0.75)`,
  outlineRgb: '40,48,60',
  axisLabel: `rgba(${MUTED},0.85)`,
  axisFaint: `rgba(${MUTED},0.75)`,
  readout: `rgba(${INK},0.95)`,
  readoutDim: `rgba(${MUTED},0.95)`,
  riderLine: `rgba(${INK},0.75)`,
  riderDot: '#141a22',
  elevationHoverLine: `rgba(${INK},0.35)`,
  hoverRing: '#fff',
  elevationTooltipFill: 'rgba(255,255,255,0.96)',
  // these two match the legend's --smoother-original and --accent
  smootherOriginal: 'rgba(90,102,118,0.85)',
  smootherSmoothed: '#1f6feb',
  smootherZero: `rgba(${INK},0.2)`,
  smootherLimit: 'rgba(163,111,0,0.55)',
  smootherCursor: `rgba(${INK},0.45)`,
  compareTrainer: '#1f6feb',
  compareMeter: '#c25e00',
};

export function graphPalette(theme: Theme): Readonly<GraphPalette> {
  return theme === 'light' ? LIGHT_GRAPH : DARK_GRAPH;
}
