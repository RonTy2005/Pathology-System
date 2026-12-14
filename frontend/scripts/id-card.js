(() => {
function buildIdCardData(user) {
  return {
    name: user.full_name || user.fullName || user.username || "",
    role: user.employment_title || user.employmentTitle || user.role || "",
    employeeCode: user.employee_code || user.employeeCode || "",
    joiningDate: user.joining_date || user.joiningDate || "",
    username: user.username || "",
    profileImage: user.profile_image || user.profileImage || "",
  };
}

function loadCanvasImage(src) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error(`Unable to load image: ${src}`));
    image.src = src;
  });
}

function drawCoverImage(ctx, image, x, y, width, height) {
  const targetRatio = width / height;
  const sourceRatio = image.width / image.height;
  let sourceWidth = image.width;
  let sourceHeight = image.height;
  let sourceX = 0;
  let sourceY = 0;

  if (sourceRatio > targetRatio) {
    sourceWidth = image.height * targetRatio;
    sourceX = (image.width - sourceWidth) / 2;
  } else {
    sourceHeight = image.width / targetRatio;
    sourceY = (image.height - sourceHeight) / 2;
  }

  ctx.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, x, y, width, height);
}

function drawRoundedRect(ctx, x, y, width, height, radius) {
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + width - radius, y);
  ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
  ctx.lineTo(x + width, y + height - radius);
  ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
  ctx.lineTo(x + radius, y + height);
  ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function getIdCardInitials(value) {
  const parts = String(value || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  return (parts.slice(0, 2).map((part) => part[0]).join("") || "ID").toUpperCase();
}

function setIdCardFont(ctx, weight, size) {
  ctx.font = `${weight} ${size}px "Segoe UI", Arial, sans-serif`;
}

function getFittedIdCardText(ctx, value, maxWidth, preferredSize, minSize, weight = "700") {
  const text = String(value || "-");
  let size = preferredSize;

  while (size > minSize) {
    setIdCardFont(ctx, weight, size);
    if (ctx.measureText(text).width <= maxWidth) return { text, size };
    size -= 1;
  }

  setIdCardFont(ctx, weight, minSize);
  if (ctx.measureText(text).width <= maxWidth) return { text, size: minSize };

  let shortened = text;
  while (shortened.length > 1 && ctx.measureText(`${shortened}...`).width > maxWidth) {
    shortened = shortened.slice(0, -1);
  }
  return { text: `${shortened}...`, size: minSize };
}

function drawFittedIdCardText(ctx, value, x, y, maxWidth, preferredSize, minSize, weight = "700") {
  const result = getFittedIdCardText(ctx, value, maxWidth, preferredSize, minSize, weight);
  setIdCardFont(ctx, weight, result.size);
  ctx.fillText(result.text, x, y);
}

function drawIdCardPhotoPlaceholder(ctx, x, y, width, height, initials) {
  const gradient = ctx.createLinearGradient(x, y, x + width, y + height);
  gradient.addColorStop(0, "#1a857a");
  gradient.addColorStop(1, "#0c3f3b");
  drawRoundedRect(ctx, x, y, width, height, 18);
  ctx.fillStyle = gradient;
  ctx.fill();

  ctx.fillStyle = "rgba(255, 255, 255, 0.12)";
  ctx.beginPath();
  ctx.arc(x + width - 20, y + 26, 58, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "#ffffff";
  ctx.textAlign = "center";
  setIdCardFont(ctx, "700", 48);
  ctx.fillText(initials, x + width / 2, y + height / 2 + 16);
  ctx.textAlign = "left";
}

function drawIdCardField(ctx, label, value, x, y, width) {
  drawRoundedRect(ctx, x, y, width, 58, 12);
  ctx.fillStyle = "#f4f8f7";
  ctx.fill();

  ctx.fillStyle = "#6f837d";
  setIdCardFont(ctx, "700", 10);
  ctx.fillText(label, x + 15, y + 20);

  ctx.fillStyle = "#173f38";
  drawFittedIdCardText(ctx, value || "-", x + 15, y + 43, width - 30, 17, 13, "700");
}

async function drawIdCard(idCardCanvas, user, settings = {}) {
  const ID_CARD_ADDRESS = settings.address || "";
  const ID_CARD_PHONE = settings.phone || "";
  const getBusinessName = () => settings.businessName || "Diagnostic Centre";
  const ctx = idCardCanvas.getContext("2d");
  const card = buildIdCardData(user);
  const width = idCardCanvas.width;
  const height = idCardCanvas.height;
  const hasSelectedEmployee = Boolean(card.name || card.username || card.employeeCode);
  const staffName = card.name || "Select a staff member";
  const staffRole = card.role || "Employee identity preview";
  const joiningDate = card.joiningDate ? formatDate(card.joiningDate) : "Not recorded";
  const facilityName = getBusinessName() || "Diagnostic Centre";
  const contactLine = [ID_CARD_ADDRESS, ID_CARD_PHONE ? `Phone: ${ID_CARD_PHONE}` : ""]
    .filter(Boolean)
    .join(" | ") || "Official staff identity card";

  ctx.clearRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, width, height);

  const leftGradient = ctx.createLinearGradient(0, 0, 310, height);
  leftGradient.addColorStop(0, "#0a3934");
  leftGradient.addColorStop(0.52, "#0d6259");
  leftGradient.addColorStop(1, "#082c2a");
  ctx.fillStyle = leftGradient;
  ctx.fillRect(0, 0, 310, height);

  ctx.fillStyle = "rgba(94, 234, 212, 0.13)";
  ctx.beginPath();
  ctx.arc(286, 68, 138, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(25, 490, 154, 0, Math.PI * 2);
  ctx.fill();

  ctx.fillStyle = "rgba(13, 98, 89, 0.08)";
  ctx.fillRect(310, 0, width - 310, height);
  ctx.fillStyle = "#e2efec";
  ctx.fillRect(310, 0, 8, height);

  drawRoundedRect(ctx, 42, 38, 42, 42, 13);
  ctx.fillStyle = "rgba(255, 255, 255, 0.16)";
  ctx.fill();
  ctx.fillStyle = "#bffbf1";
  ctx.textAlign = "center";
  setIdCardFont(ctx, "500", 30);
  ctx.fillText("+", 63, 68);
  ctx.textAlign = "left";

  ctx.fillStyle = "#a7f3e8";
  setIdCardFont(ctx, "700", 10);
  ctx.fillText("STAFF IDENTITY", 42, 105);
  ctx.fillStyle = "#ffffff";
  drawFittedIdCardText(ctx, facilityName, 42, 135, 224, 21, 15, "700");
  ctx.fillStyle = "rgba(236, 253, 245, 0.72)";
  setIdCardFont(ctx, "600", 11);
  ctx.fillText("OFFICIAL PERSONNEL", 42, 158);

  const photoX = 42;
  const photoY = 190;
  const photoWidth = 226;
  const photoHeight = 234;
  let imageLoaded = false;

  if (card.profileImage) {
    try {
      const image = await loadCanvasImage(card.profileImage);
      ctx.save();
      drawRoundedRect(ctx, photoX, photoY, photoWidth, photoHeight, 18);
      ctx.clip();
      drawCoverImage(ctx, image, photoX, photoY, photoWidth, photoHeight);
      ctx.restore();
      imageLoaded = true;
    } catch (_error) {
      imageLoaded = false;
    }
  }

  if (!imageLoaded) {
    drawIdCardPhotoPlaceholder(ctx, photoX, photoY, photoWidth, photoHeight, getIdCardInitials(staffName));
  }

  drawRoundedRect(ctx, photoX, photoY, photoWidth, photoHeight, 18);
  ctx.strokeStyle = "rgba(255, 255, 255, 0.58)";
  ctx.lineWidth = 3;
  ctx.stroke();

  drawRoundedRect(ctx, 42, 447, 166, 30, 15);
  ctx.fillStyle = "rgba(255, 255, 255, 0.13)";
  ctx.fill();
  ctx.fillStyle = "#d4fbf5";
  setIdCardFont(ctx, "700", 10);
  ctx.fillText(hasSelectedEmployee ? (user.active === 0 || user.active === false ? "INACTIVE STAFF PROFILE" : "ACTIVE STAFF PROFILE") : "PREVIEW MODE", 56, 467);

  ctx.fillStyle = "rgba(236, 253, 245, 0.68)";
  drawFittedIdCardText(ctx, contactLine, 42, 505, 226, 11, 8, "600");

  ctx.fillStyle = "#0b6c62";
  setIdCardFont(ctx, "800", 11);
  ctx.fillText("EMPLOYEE IDENTITY CARD", 356, 62);
  ctx.fillStyle = "#7c8d88";
  setIdCardFont(ctx, "600", 11);
  ctx.fillText("VALID FOR OFFICIAL DUTIES", 356, 84);

  drawRoundedRect(ctx, 744, 42, 108, 32, 16);
  ctx.fillStyle = "#e3f6f2";
  ctx.fill();
  ctx.fillStyle = "#0c6e64";
  ctx.textAlign = "center";
  setIdCardFont(ctx, "800", 10);
  ctx.fillText("STAFF CARD", 798, 63);
  ctx.textAlign = "left";

  ctx.strokeStyle = "#dce9e6";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(356, 111);
  ctx.lineTo(852, 111);
  ctx.stroke();

  ctx.fillStyle = "#748983";
  setIdCardFont(ctx, "800", 10);
  ctx.fillText("EMPLOYEE NAME", 356, 143);
  ctx.fillStyle = "#163f38";
  drawFittedIdCardText(ctx, staffName, 356, 184, 476, 34, 22, "700");

  drawRoundedRect(ctx, 356, 204, 250, 31, 15);
  ctx.fillStyle = "#edf8f5";
  ctx.fill();
  ctx.fillStyle = "#0d6d63";
  drawFittedIdCardText(ctx, String(staffRole).toUpperCase(), 371, 225, 220, 12, 9, "800");

  drawIdCardField(ctx, "STAFF ID", card.employeeCode || "Not assigned", 356, 262, 236);
  drawIdCardField(ctx, "USERNAME", card.username || "Not assigned", 616, 262, 236);
  drawIdCardField(ctx, "JOINING DATE", joiningDate, 356, 342, 236);
  drawIdCardField(ctx, "FACILITY", facilityName, 616, 342, 236);

  ctx.fillStyle = "#526963";
  setIdCardFont(ctx, "600", 11);
  ctx.fillText("This card remains the property of the facility and must be carried while on duty.", 356, 454);
  ctx.fillStyle = "#8a9c98";
  setIdCardFont(ctx, "600", 10);
  ctx.fillText("Identity details are generated from the current employee record.", 356, 478);

  ctx.fillStyle = "#0d7469";
  ctx.fillRect(356, 502, 496, 5);
}


window.LabShieldIdCard = { draw: drawIdCard };
})();
