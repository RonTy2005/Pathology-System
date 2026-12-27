const form = document.getElementById('subscriptionForm');
const code = document.getElementById('pairingCode');
const check = document.getElementById('refreshLicence');
const proceed = document.getElementById('continueLicence');
const user = getUser();
function displayLicence(state) {
  document.getElementById('installationId').textContent = state.labId;
  const labels = {
    unpaired:'An internet connection is required for pairing.',
    blocked:'This installation has been blocked by the licence provider.',
    scheduled:'Access starts on '+state.issuedOn+'.',
    active:state.daysRemaining+' days left. Valid through '+state.expiresOn+'.',
    grace:'Renewal grace period. The licence expired on '+state.expiresOn+'.',
    read_only:'The grace period has ended. Existing records are read-only.'
  };
  if(state.plan==='forever_free'){
    labels.active='₹1 per registration. No expiry. Check in online by '+state.checkBy+'.';
    labels.grace='Monthly check-in overdue. Connect to the internet during the seven-day grace period.';
    labels.read_only=state.overdue
      ? 'Registration charges are overdue. An administrator can open Registration payments to submit a transfer reference.'
      : 'Check in online to restore registration and editing.';
  }
  document.getElementById('licenceState').textContent = state.plan==='forever_free'?'Forever Free · '+labels[state.status]:(state.plan ? state.plan.toUpperCase()+' · ' : '') + labels[state.status];
  form.hidden = state.configured;
  proceed.hidden = !state.active;
  if(state.active) localStorage.removeItem('labSubscriptionExpired');
}
async function loadLicence(action) {
  const button = form.querySelector('button');
  check.disabled = button.disabled = true;
  showMessage('subscriptionMessage','Checking licence…');
  try {
    const state = action === 'local' ? await API.request('/api/settings/subscription') :
      await API.request('/api/settings/subscription/pair',{method:'POST',body:JSON.stringify(action==='pair'?{code:code.value}:{})});
    displayLicence(state);
    code.value='';
    showMessage('subscriptionMessage',action==='pair'?'Server paired.':'');
  } catch(error) { showMessage('subscriptionMessage',error.message,true); }
  finally {check.disabled = button.disabled = false;}
}
form.addEventListener('submit',event=>{event.preventDefault();loadLicence('pair');});
check.addEventListener('click',()=>loadLicence('refresh'));
proceed.addEventListener('click',async()=>{
  try {
    const settings=await API.request('/api/settings/business');
    window.location.href=settings.setupCompleted ? getRoleHome(user.role,user) : 'setup.html';
  } catch(error) {showMessage('subscriptionMessage',error.message,true);}
});
document.getElementById('logoutBtn').addEventListener('click', async()=>{
  try {await API.request('/api/auth/logout',{method:'POST'});}
  finally {clearSession();window.location.href='login.html';}
});
if(user?.role==='superadmin') loadLicence('local');
else window.location.href='login.html';
