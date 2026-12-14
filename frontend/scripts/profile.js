(() => {
  const currentUser = protectPage();
  if (!currentUser) return;
  const params = new URLSearchParams(location.search);
  if (params.get('embedded') === '1') document.body.classList.add('profile-embedded');
  const requestedId = params.get('user');
  const otherProfile = Boolean(requestedId && String(currentUser.id) !== requestedId);
  const byId = id => document.getElementById(id);
  const back = byId('profileBack');
  back.href = otherProfile ? 'admin.html#window-employee-management' : getRoleHome(currentUser.role, currentUser);
  if (back.getAttribute('href') === 'profile.html') back.hidden = true;
  let currentProfile = null;
  let facility = {};

  function showMessage(id, text, isError = false) {
    const node = byId(id);
    node.textContent = text;
    node.classList.toggle('error', isError);
    node.hidden = !text;
  }
  function dateText(value) {
    if (!value) return 'Not recorded';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Not recorded' : date.toLocaleDateString('en-IN', { day:'2-digit', month:'short', year:'numeric' });
  }
  function displayRole(value) { return String(value || 'Employee').replace(/_/g, ' ').replace(/\b\w/g, char => char.toUpperCase()); }
  function list(value) {
    if (Array.isArray(value)) return value;
    try { const parsed=JSON.parse(value || '[]'); return Array.isArray(parsed) ? parsed : []; } catch { return []; }
  }
  async function display(user) {
    currentProfile = user;
    const name = user.full_name || user.username || 'Employee';
    byId('profileTitle').textContent = otherProfile ? 'Employee profile' : 'My profile';
    byId('profileSubtitle').textContent = otherProfile ? 'Employee account and staff identity details.' : 'Your account and staff identity details.';
    byId('identityTitle').textContent = name;
    byId('profileRole').textContent = user.employment_title || displayRole(user.role);
    byId('profileUsername').textContent = user.username || 'Not recorded';
    byId('profileEmployeeId').textContent = user.employee_code || 'Not assigned';
    byId('profileJoining').textContent = dateText(user.joining_date);
    byId('profileSystemRole').textContent = displayRole(user.role);
    byId('profileAccountStatus').textContent = user.active ? 'Active' : 'Inactive';
    byId('profileImageUpdated').textContent = dateText(user.id_card_updated_at);
    byId('profilePasswordChanged').textContent = dateText(user.password_changed_at);
    const avatar = byId('profileAvatar');
    const image = typeof user.profile_image === 'string' && /^data:image\/(?:png|jpeg|webp);base64,/i.test(user.profile_image) ? user.profile_image : '';
    avatar.hidden = !image;
    if (image) avatar.src = image; else avatar.removeAttribute('src');
    const fallback = byId('avatarFallback');
    fallback.hidden = Boolean(image);
    fallback.textContent = name.trim().split(/\s+/).slice(0,2).map(part => part[0]).join('').toUpperCase() || 'LS';
    byId('photoSettings').hidden = otherProfile;
    byId('passwordSettings').hidden = otherProfile;
    byId('profileAccess').hidden = !otherProfile;
    if (otherProfile) {
      byId('profilePermissions').textContent = list(user.permissions).map(displayRole).join(' · ') || 'No permissions assigned.';
      const controls = user.access_controls && typeof user.access_controls === 'object' ? user.access_controls : {};
      const enabledControls = Object.keys(controls).filter(key => controls[key]).map(displayRole);
      byId('profileControls').textContent = enabledControls.length ? `Access options: ${enabledControls.join(', ')}` : 'No additional access options enabled.';
      const modalities = list(user.diagnostic_modalities);
      byId('profileModalities').textContent = modalities.length ? `Modalities: ${modalities.map(displayRole).join(', ')}` : '';
    }
    await window.LabShieldIdCard.draw(byId('profileCardCanvas'), user, facility);
    byId('profileContent').hidden = false;
  }

  async function load() {
    const own = await API.request('/api/auth/profile');
    facility = own.facility || {};
    setBusinessName(facility.businessName);
    const user = otherProfile ? (await API.request(`/api/users/${encodeURIComponent(requestedId)}`)).user : own.user;
    await display(user);
  }
  const readImage = file => new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Unable to read the image.'));
    reader.readAsDataURL(file);
  });
  byId('profilePhotoForm').addEventListener('submit', async event => {
    event.preventDefault();
    const button = event.submitter || event.currentTarget.querySelector('button[type=submit]');
    const file = byId('profilePhoto').files[0];
    if (!file || !['image/png','image/jpeg','image/webp'].includes(file.type) || file.size > 2 * 1024 * 1024) return showMessage('profilePhotoMessage','Choose a PNG, JPEG or WebP image under 2 MB.',true);
    button.disabled = true;
    try { await API.request('/api/auth/profile/image', { method:'PATCH', body:JSON.stringify({ profileImage:await readImage(file) }) });
      byId('profilePhotoForm').reset(); await load(); showMessage('profilePhotoMessage','Photo updated.');
    } catch (error) { showMessage('profilePhotoMessage',error.message,true); } finally { button.disabled=false; }
  });
  byId('removeProfilePhoto').addEventListener('click', async event => {
    const button = event.currentTarget;
    button.disabled = true;
    try { await API.request('/api/auth/profile/image', { method:'PATCH', body:JSON.stringify({ profileImage:null }) });
      await load(); showMessage('profilePhotoMessage','Photo removed.');
    } catch (error) { showMessage('profilePhotoMessage',error.message,true); } finally { button.disabled=false; }
  });
  byId('profilePasswordForm').addEventListener('submit', async event => {
    event.preventDefault();
    const form=event.currentTarget;
    const button=event.submitter || form.querySelector('button');
    const currentPassword=byId('currentPassword').value, newPassword=byId('profileNewPassword').value;
    if (newPassword !== byId('confirmPassword').value) return showMessage('profilePasswordMessage','New passwords do not match.',true);
    button.disabled=true;
    try { await API.request('/api/auth/profile/password',{method:'POST',body:JSON.stringify({currentPassword,newPassword})});
      form.reset(); await load(); showMessage('profilePasswordMessage','Password changed. Other sessions have been signed out.');
    } catch (error) { showMessage('profilePasswordMessage',error.message,true); } finally { button.disabled=false; }
  });
  byId('downloadProfileCard').addEventListener('click', () => {
    if (!currentProfile) return;
    const link=document.createElement('a'); link.href=byId('profileCardCanvas').toDataURL('image/png');
    link.download=`${String(currentProfile.employee_code || currentProfile.username || 'staff-id-card').replace(/[^a-z0-9_-]/gi,'_')}.png`; link.click();
  });
  load().catch(error => showMessage('profileError',error.message || 'Unable to load this profile.',true));
})();
