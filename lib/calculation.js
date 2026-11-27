'use strict';
function fail(message, status = 400) { const e = new Error(message); e.status = status; throw e; }
function positive(value, label, max = 1e6) {
  if (!['number','string'].includes(typeof value) || (typeof value === 'string' && value.trim() === '')) fail(`${label}을 입력하세요.`);
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0 || n > max) fail(`${label}은 0보다 크고 ${max} 이하인 숫자여야 합니다.`);
  return n;
}
function calculate(input, density) {
  const quantity = positive(input.quantity, '수량');
  if (!Number.isInteger(quantity)) fail('수량은 정수여야 합니다.');
  const d = positive(density, '계산용 밀도', 100);
  const shape = input.shape;
  const dimensions = {};
  let volumeMm3, volume;
  const dim = key => dimensions[key] = positive(input.dimensions?.[key], key + '(mm)');
  if (shape === 'volume') volume = positive(input.volume, '부피(cm³)', 1e15);
  else if (shape === 'block') volumeMm3 = dim('width') * dim('height') * dim('length');
  else if (shape === 'cylinder') volumeMm3 = Math.PI / 4 * dim('diameter') ** 2 * dim('length');
  else if (shape === 'tube') {
    const outer = dim('outerDiameter'), inner = dim('innerDiameter');
    if (inner >= outer) fail('내경은 외경보다 작아야 합니다.');
    volumeMm3 = Math.PI / 4 * (outer ** 2 - inner ** 2) * dim('length');
  } else fail('지원하지 않는 형상입니다.');
  if (volume === undefined) volume = volumeMm3 / 1000; // mm³ -> cm³
  const unitWeight = volume * d / 1000; // grams -> kg
  const totalWeight = unitWeight * quantity;
  if (![volume, unitWeight, totalWeight].every(Number.isFinite)) fail('계산 범위를 초과했습니다.');
  return { shape, dimensions, quantity, density: d, volume, unitWeight, totalWeight, densityAssessment: '기준정보의 계산용 밀도 적용 (실측 판정 아님)' };
}
module.exports = { calculate, fail };


