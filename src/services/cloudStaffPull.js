// The applier commits first. Invalidation is repeated on replay so a failure
// between the database commit and acknowledgement cannot leave cached access.
function createCloudStaffPull({applier,receive,acknowledge,invalidate}) {
  let running=false;
  async function flush() {
    if (running) return {busy:true,applied:0};
    running=true;let applied=0;
    try {
      for (let n=0;n<10;n++) {
        const response=await receive();
        if (!response || !Object.prototype.hasOwnProperty.call(response,'account')) throw new Error('Invalid cloud account response');
        if (response.account===null) break;
        const account=response.account;
        const result=await applier.apply(account);
        if (!result || !Number.isSafeInteger(result.userId) || result.userId<1) throw new Error('Invalid local account result');
        await invalidate(result.userId);
        await acknowledge({sourceUserKey:account.sourceUserKey,revision:account.revision});
        applied++;
      }
      return {applied};
    } finally {running=false;}
  }
  return {flush};
}
module.exports={createCloudStaffPull};
