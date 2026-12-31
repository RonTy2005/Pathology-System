(() => {
  const embedded = window.self !== window.top && new URLSearchParams(location.search).get('embedded') === '1';
  if (embedded) {
    // The parent workspace owns the sidebar, profile and logout controls.
    document.querySelector('.sidebar').remove();
    document.querySelector('.app-shell').classList.add('collection-embedded');
  }
  const user=protectPage();if(!user)return;
  if(!hasPermission('assign_collection_cases')) { location.href=getRoleHome(user.role,user);return; }
  if (!embedded) {
    const home = getRoleHome(user.role, user);
    const back = document.getElementById('collectionBack');
    back.href = home;
    back.hidden = home === 'collection-requests.html';
  }
  const form=document.getElementById('collectionForm'), message=document.getElementById('collectionMessage'), list=document.getElementById('collectionList');
  const storageKey=`labshield.pendingLocalCollection.${user.id}`;
  let pending=null;
  const newId=()=>{
    if(crypto.randomUUID)return crypto.randomUUID();
    const bytes=crypto.getRandomValues(new Uint8Array(16));bytes[6]=(bytes[6]&15)|64;bytes[8]=(bytes[8]&63)|128;
    const hex=Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
  };
  const refresh=async()=>{
    const prior=sessionStorage.getItem(storageKey);
    if(prior && !pending){const found=await API.request(`/api/collection-requests/${encodeURIComponent(prior)}`);sessionStorage.removeItem(storageKey);message.textContent=found.found?`Previous registration ${found.patientCode} was saved.`:'The previous registration was not saved. You may try again.';}
    const [roster,items]=await Promise.all([API.request('/api/collection-requests/assignees'),API.request('/api/collection-requests')]);
    const select=form.elements.assigneeUsername,previous=select.value;select.textContent='';
    const blank=document.createElement('option');blank.value='';blank.textContent='Choose an online account';select.append(blank);
    for(const person of roster.assignees){const option=document.createElement('option');option.value=person.username;option.textContent=`${person.name} (${person.role==='agent'?'Collector':'Associate'})`;select.append(option);}
    if(Array.from(select.options).some(option=>option.value===previous))select.value=previous;
    list.textContent='';
    if(!items.requests.length)list.textContent='No collection requests yet.';
    for(const item of items.requests){const row=document.createElement('p');row.textContent=`${item.name} - ${item.patient_code} - ${item.assignee_username} - ${item.status}${item.sync_status==='pending'?' - Waiting for sync':''}`;list.append(row);}
    if(!roster.assignees.length)message.textContent='No online accounts have synchronized yet. Connect the lab to the internet and refresh.';
  };
  form.addEventListener('submit',async event=>{
    event.preventDefault();const button=form.querySelector('button[type=submit]');button.disabled=true;message.textContent='';
    try{if(!pending){pending={requestId:newId(),assigneeUsername:form.elements.assigneeUsername.value,patient:{name:form.elements.name.value,phone:form.elements.phone.value,address:form.elements.address.value,age:form.elements.age.value===''?null:Number(form.elements.age.value),gender:form.elements.gender.value}};sessionStorage.setItem(storageKey,pending.requestId);}const result=await API.request('/api/collection-requests',{method:'POST',body:JSON.stringify(pending)});sessionStorage.removeItem(storageKey);pending=null;form.reset();await refresh();message.textContent=`Patient ${result.patientCode} registered. The assignment will appear online after synchronization.`;}
    catch(error){message.textContent=`${error.message || 'Could not register the collection request.'} Retry the same request, or reload to check whether it was saved.`;}finally{button.disabled=false;}
  });
  document.getElementById('collectionRefresh').addEventListener('click',()=>refresh().catch(error=>{message.textContent=error.message;}));
  refresh().catch(error=>{message.textContent=error.message;});
})();
