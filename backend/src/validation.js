function validDate(value) {
  return typeof value === 'string' && value >= '1000-01-01' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10) === value;
}
function validPassword(value) {
  return typeof value === 'string' && value.length >= 8 && Buffer.byteLength(value) <= 72;
}
function validId(value) {
  return (typeof value === 'number' || typeof value === 'string' && /^\d+$/.test(value)) && Number.isSafeInteger(Number(value)) && Number(value) > 0 && Number(value) <= 4294967295;
}
function validAmount(value) {
  return (typeof value === 'number' || typeof value === 'string' && /^\d+(\.\d{1,2})?$/.test(value)) && Number.isFinite(Number(value)) && Number(value) >= .01 && Number(value) <= 1e7 && Math.abs(Number(value)*100-Math.round(Number(value)*100)) < 1e-6;
}
module.exports = {validDate,validPassword,validId,validAmount};
