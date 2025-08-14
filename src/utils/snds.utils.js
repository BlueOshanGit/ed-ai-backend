exports.getSNDSApiDate = () => {
  const pst = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
  pst.setDate(pst.getDate() - 1);
  const mm = String(pst.getMonth() + 1).padStart(2, '0');
  const dd = String(pst.getDate()).padStart(2, '0');
  const yy = String(pst.getFullYear()).slice(-2);
  return `${mm}${dd}${yy}`; // MMDDYY
};

exports.getPSTDateString = () => {
  const pst = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Los_Angeles' }));
  pst.setDate(pst.getDate() - 1);
  return pst.toISOString().split('T')[0]; // YYYY-MM-DD
};
