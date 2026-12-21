const LAB = /^lab_[a-f0-9]{32}$/;

// The inbox is responsible for applying each command atomically and
// idempotently. Acknowledgement happens only after the local commit succeeds.
function createCloudBookingPull({ labId, inbox, receive, acknowledge, afterApply = async () => {} }) {
  if (!LAB.test(labId || '') || !inbox || typeof inbox.apply !== 'function' || typeof receive !== 'function' || typeof acknowledge !== 'function') throw new Error('Invalid booking pull configuration');
  let running = false;
  async function flush() {
    if (running) return { busy: true, applied: 0 };
    running = true;
    let applied = 0;
    try {
      for (let n = 0; n < 10; n++) {
        const response = await receive();
        if (!response || !Object.prototype.hasOwnProperty.call(response, 'booking')) throw new Error('Invalid cloud booking response');
        if (response.booking === null) break;
        const booking = response.booking;
        if (booking.labId !== labId || !booking.payload || typeof booking.payload.billNo !== 'string') throw new Error('Invalid cloud booking');
        const result = await inbox.apply(booking);
        if (!result || result.billNo !== booking.payload.billNo) throw new Error('Local bill number does not match the online bill');
        const details=await afterApply(result);
        await acknowledge({ bookingId: booking.commandId, billNo: result.billNo, ...(details?.patientCode ? {patientCode:details.patientCode} : {}) });
        applied++;
      }
      return { applied };
    } finally { running = false; }
  }
  return { flush };
}
module.exports = { createCloudBookingPull };
