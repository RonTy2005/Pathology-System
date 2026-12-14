const { createHash } = require('node:crypto');

function listImagingReportDoctors(settings = {}) {
  const doctors = [{
    name: settings.reportDoctorName,
    category: settings.reportDoctorCategory || 'blood',
    qualification: settings.reportDoctorQualification,
    registrationNo: settings.reportDoctorRegistrationNo,
    signatureDataUrl: settings.reportDoctorSignatureDataUrl,
  }, ...(settings.additionalReportDoctors || [])];
  return doctors.filter(doctor => doctor.category === 'other' && doctor.name && /^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(String(doctor.signatureDataUrl || '')))
    .map(doctor => {
      const snapshot = { name: String(doctor.name), qualification: String(doctor.qualification || ''), registrationNo: String(doctor.registrationNo || ''), signatureDataUrl: doctor.signatureDataUrl };
      return { key: createHash('sha256').update(JSON.stringify(snapshot)).digest('hex'), ...snapshot };
    });
}

function parseImagingReportDoctor(value) {
  try {
    const doctor = typeof value === 'string' ? JSON.parse(value) : value;
    if (!doctor || typeof doctor !== 'object' || !doctor.name || !/^data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/]+={0,2}$/i.test(String(doctor.signatureDataUrl || ''))) return null;
    return { name: String(doctor.name).slice(0, 100), qualification: String(doctor.qualification || '').slice(0, 160), registrationNo: String(doctor.registrationNo || '').slice(0, 80), signatureDataUrl: doctor.signatureDataUrl };
  } catch (_) { return null; }
}

function parseImagingReportDoctors(value) {
  try {
    const data = typeof value === 'string' ? JSON.parse(value) : value;
    return (Array.isArray(data) ? data : [data]).map(parseImagingReportDoctor).filter(Boolean);
  } catch (_) { return []; }
}

function resolveImagingReportDoctors(selection, saved, settings) {
  const previous = parseImagingReportDoctors(saved);
  if (selection === undefined || selection === 'saved') return previous;
  if (selection === null || selection === '') return [];
  const choices = Array.isArray(selection) ? selection : [selection];
  if (choices.length > 24) { const error = new Error('Too many reporting doctors selected.'); error.statusCode = 400; throw error; }
  const available = listImagingReportDoctors(settings);
  const result = [];
  for (const choice of new Set(choices)) {
    const match = typeof choice === 'string' && /^saved:\d+$/.test(choice)
      ? previous[Number(choice.slice(6))] : available.find(doctor => doctor.key === choice);
    if (!match) { const error = new Error('The selected reporting doctor is no longer available. Choose a doctor again.'); error.statusCode = 400; throw error; }
    const { key, ...snapshot } = match;
    if (!result.some(item => JSON.stringify(item) === JSON.stringify(snapshot))) result.push(snapshot);
  }
  return result;
}

function resolveImagingReportDoctor(selection, saved, settings) {
  if (selection === undefined || selection === 'saved') return parseImagingReportDoctor(saved);
  if (selection === '' || selection === null) return null;
  const doctor = listImagingReportDoctors(settings).find(item => item.key === selection);
  if (!doctor) { const error = new Error('The selected reporting doctor is no longer available. Choose a doctor again.'); error.statusCode = 400; throw error; }
  const { key, ...snapshot } = doctor;
  return snapshot;
}

module.exports = { listImagingReportDoctors, parseImagingReportDoctor, resolveImagingReportDoctor, parseImagingReportDoctors, resolveImagingReportDoctors };
