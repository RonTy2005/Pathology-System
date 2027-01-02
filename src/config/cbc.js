const CBC_COMMON_PARAMETERS = [
  { parameterName: "Hb(Haemoglobin)", label: "Hemoglobin (Hb)", aliases: ["hemoglobin", "haemoglobin", "hb"], unit: "g/dL", normalRange: "13.0 - 17.0", section: "HEMOGLOBIN", entryMode: "manual" },
  { parameterName: "Erythrocytes", label: "Total RBC Count", aliases: ["erythrocytes", "total rbc count", "rbc count"], unit: "mill/cumm", normalRange: "4.50 - 5.50", section: "RBC COUNT", entryMode: "manual" },
  { parameterName: "PCV (Packed Cell Volume)", label: "Packed Cell Volume (PCV)", aliases: ["pcv", "packed cell volume", "hematocrit"], unit: "%", normalRange: "40 - 50", section: "BLOOD INDICES", entryMode: "manual" },
  { parameterName: "MCV (Mean Corpuscular Volume)", label: "Mean Corpuscular Volume (MCV)", aliases: ["mcv", "mean corpuscular volume"], unit: "fL", normalRange: "83 - 101", section: "BLOOD INDICES", entryMode: "calculated", formula: "{PCV (Packed Cell Volume)} * 10 / {Erythrocytes}", precision: 2 },
  { parameterName: "MCH (Mean Corpuscular Haemoglobin)", label: "Mean Corpuscular Haemoglobin (MCH)", aliases: ["mch", "mean corpuscular haemoglobin", "mean corpuscular hemoglobin"], unit: "pg", normalRange: "27 - 32", section: "BLOOD INDICES", entryMode: "calculated", formula: "{Hb(Haemoglobin)} * 10 / {Erythrocytes}", precision: 1 },
  { parameterName: "MCHC (Mean Corpuscular Hb. Concentration)", label: "Mean Corpuscular Haemoglobin Concentration (MCHC)", aliases: ["mchc", "mean corpuscular hb concentration"], unit: "g/dL", normalRange: "32.5 - 34.5", section: "BLOOD INDICES", entryMode: "calculated", formula: "{Hb(Haemoglobin)} * 100 / {PCV (Packed Cell Volume)}", precision: 1 },
  { parameterName: "RDW", label: "RDW", aliases: ["rdw", "red cell distribution width"], unit: "%", normalRange: "11.6 - 14.0", section: "BLOOD INDICES", entryMode: "manual" },
  { parameterName: "Leukocytes", label: "Total WBC Count", aliases: ["leukocytes", "leucocytes", "total wbc count", "tlc", "total leukocytes count"], unit: "cumm", normalRange: "4000 - 11000", section: "WBC COUNT", entryMode: "manual" },
  { parameterName: "Neutrophils", label: "Neutrophils", aliases: ["neutrophils", "neutrophil"], unit: "%", normalRange: "50 - 62", section: "DIFFERENTIAL WBC COUNT", entryMode: "manual" },
  { parameterName: "Lymphocytes", label: "Lymphocytes", aliases: ["lymphocytes", "lymphocyte"], unit: "%", normalRange: "20 - 40", section: "DIFFERENTIAL WBC COUNT", entryMode: "manual" },
  { parameterName: "Eosinophils", label: "Eosinophils", aliases: ["eosinophils", "eosinophil"], unit: "%", normalRange: "00 - 06", section: "DIFFERENTIAL WBC COUNT", entryMode: "manual" },
  { parameterName: "Monocytes", label: "Monocytes", aliases: ["monocytes", "monocyte"], unit: "%", normalRange: "00 - 10", section: "DIFFERENTIAL WBC COUNT", entryMode: "manual" },
  { parameterName: "Basophils", label: "Basophils", aliases: ["basophils", "basophil"], unit: "%", normalRange: "00 - 02", section: "DIFFERENTIAL WBC COUNT", entryMode: "manual" },
  { parameterName: "Platelet Count", label: "Platelet Count", aliases: ["platelet count", "platelets"], unit: "cumm", normalRange: "150000 - 410000", section: "PLATELET COUNT", entryMode: "manual" },
];

const CBC_ESR_PARAMETER = {
  parameterName: "1st Hr. (Westergren Method)",
  label: "ESR",
  aliases: ["esr", "erythrocyte sedimentation rate", "1st hr", "westegren", "westergren"],
  unit: "mm/hr",
  normalRange: "0 - 15",
  section: "ESR",
  method: "1st Hr. (Westergren Method)",
};

// Standard CBC layouts can include an explicitly entered Westergren ESR.
// Its reference interval is intentionally left to each laboratory.
const CBC_STANDARD_ESR_PARAMETER = {
  parameterName: "ESR, 1st hour (Westergren method)",
  label: "1st hour (Westergren method)",
  aliases: ["ESR", "erythrocyte sedimentation rate", "1st Hr. (Westegren Method)", "1st Hour (Westegren Method)", "1st hour (Westergren method)", "ESR, 1st hour", "ESR Westergren", "ESR (Westergren)"],
  unit: "mm/hr",
  normalRange: "",
  section: "ESR (ERYTHROCYTE SEDIMENTATION RATE)",
  entryMode: "manual",
};

const CBC_STANDARD_REPORT_ORDER = [
  ["Hb(Haemoglobin)", "TOTAL COUNT"], ["Erythrocytes", "TOTAL COUNT"], ["Leukocytes", "TOTAL COUNT"],
  ["Neutrophils", "DIFFERENTIAL COUNT"], ["Lymphocytes", "DIFFERENTIAL COUNT"], ["Monocytes", "DIFFERENTIAL COUNT"],
  ["Eosinophils", "DIFFERENTIAL COUNT"], ["Basophils", "DIFFERENTIAL COUNT"],
  ["PCV (Packed Cell Volume)", "RED BLOOD CELL INDICES"], ["MCV (Mean Corpuscular Volume)", "RED BLOOD CELL INDICES"],
  ["MCH (Mean Corpuscular Haemoglobin)", "RED BLOOD CELL INDICES"], ["MCHC (Mean Corpuscular Hb. Concentration)", "RED BLOOD CELL INDICES"],
  ["RDW", "RED BLOOD CELL INDICES"], ["Platelet Count", "PLATELET COUNT"],
];

function getStandardCbcReportParameters() {
  return [
    ...CBC_STANDARD_REPORT_ORDER.map(([name, section]) => ({ ...CBC_COMMON_PARAMETERS.find(parameter => parameter.parameterName === name), section })),
    CBC_STANDARD_ESR_PARAMETER,
  ];
}

const CBC_HB_DLC_ESR_PARAMETERS = [
  CBC_COMMON_PARAMETERS[0],
  ...CBC_COMMON_PARAMETERS.filter(parameter => parameter.section === "DIFFERENTIAL WBC COUNT"),
  CBC_ESR_PARAMETER,
];

const CBC_HB_TLC_DLC_ESR_PARAMETERS = [
  CBC_COMMON_PARAMETERS[0],
  {
    ...CBC_COMMON_PARAMETERS.find(parameter => parameter.parameterName === "Leukocytes"),
    label: "Total Leucocyte Count (TLC)",
    aliases: [
      "leukocytes",
      "leucocytes",
      "total wbc count",
      "total leucocyte count",
      "total leukocyte count",
      "total leucocyte count tlc",
      "tlc",
    ],
  },
  ...CBC_COMMON_PARAMETERS.filter(parameter => parameter.section === "DIFFERENTIAL WBC COUNT"),
  CBC_ESR_PARAMETER,
];

const CBC_ABSOLUTE_PARAMETERS = [
  { parameterName: "Absolute Neutrophils", label: "Absolute Neutrophils", aliases: ["absolute neutrophils", "absolute neutrophil count"], unit: "cells/mcL", normalRange: "1500 - 7500", section: "ABSOLUTE COUNT", entryMode: "calculated", formula: "{Leukocytes} * {Neutrophils} / 100", precision: 0 },
  { parameterName: "Absolute Lymphocytes", label: "Absolute Lymphocytes", aliases: ["absolute lymphocytes", "absolute lymphocyte count"], unit: "cells/mcL", normalRange: "1300 - 3500", section: "ABSOLUTE COUNT", entryMode: "calculated", formula: "{Leukocytes} * {Lymphocytes} / 100", precision: 0 },
  { parameterName: "Absolute Eosinophils", label: "Absolute Eosinophils", aliases: ["absolute eosinophils", "absolute eosinophil count"], unit: "cells/mcL", normalRange: "00 - 500", section: "ABSOLUTE COUNT", entryMode: "calculated", formula: "{Leukocytes} * {Eosinophils} / 100", precision: 0 },
  { parameterName: "Absolute Monocytes", label: "Absolute Monocytes", aliases: ["absolute monocytes", "absolute monocyte count"], unit: "cells/mcL", normalRange: "200 - 950", section: "ABSOLUTE COUNT", entryMode: "calculated", formula: "{Leukocytes} * {Monocytes} / 100", precision: 0 },
  { parameterName: "Absolute Basophils", label: "Absolute Basophils", aliases: ["absolute basophils", "absolute basophil count"], unit: "cells/mcL", normalRange: "00 - 300", section: "ABSOLUTE COUNT", entryMode: "calculated", formula: "{Leukocytes} * {Basophils} / 100", precision: 0 },
];

const CBC_REPORT_TESTS = [
  {
    name: "CBC with ESR (Complete Blood Count with ESR)",
    code: "CBCESR",
    category: "Hematology",
    sampleType: "Whole Blood",
    turnaroundHours: 8,
    variant: "esr",
    parameters: [...CBC_COMMON_PARAMETERS, CBC_ESR_PARAMETER],
  },
  {
    name: "CBC with Absolute Count (Complete Blood Count with Absolute Count)",
    code: "CBCABS",
    category: "Hematology",
    sampleType: "Whole Blood",
    turnaroundHours: 8,
    variant: "absolute",
    parameters: [...CBC_COMMON_PARAMETERS, ...CBC_ABSOLUTE_PARAMETERS],
  },
];

function getCbcVariant(name) {
  const normalized = String(name || "").toLowerCase();
  const compactName = normalized.replace(/[^a-z0-9]/g, "");
  if (["hbtltcdlcesrprofile", "hbtlctcwbcdlcesrprofile", "hbtlcdlcesr"].includes(compactName)) return "hb-tlc-dlc-esr";
  if (["hddcesr", "hbdcesr", "hbdlcesr", "hemoglobindifferentialcountesr"].includes(compactName)) return "hb-dlc-esr";
  if (!normalized.includes("complete blood count") && !normalized.includes("cbc")) return null;
  if (normalized.includes("absolute")) return "absolute";
  if (normalized.includes("esr")) return "esr";
  return "standard";
}

function getCbcParameters(variant = "standard") {
  if (variant === "hb-dlc-esr") return CBC_HB_DLC_ESR_PARAMETERS;
  if (variant === "hb-tlc-dlc-esr") return CBC_HB_TLC_DLC_ESR_PARAMETERS;
  if (variant === "esr") return [...CBC_COMMON_PARAMETERS, CBC_ESR_PARAMETER];
  if (variant === "absolute") return [...CBC_COMMON_PARAMETERS, ...CBC_ABSOLUTE_PARAMETERS];
  return getStandardCbcReportParameters();
}

function getCbcHeading(variant = "standard") {
  if (variant === "hb-dlc-esr") return "Haemoglobin, Differential Leucocyte Count (DLC) & ESR";
  if (variant === "hb-tlc-dlc-esr") return "Hb + TLC/TC/WBC + DLC + ESR Profile";
  if (variant === "esr") return "Complete Blood Count (CBC) with ESR";
  if (variant === "absolute") return "Complete Blood Count (CBC) with Absolute Count";
  return "Complete Blood Count (CBC)";
}

module.exports = {
  CBC_COMMON_PARAMETERS,
  CBC_STANDARD_ESR_PARAMETER,
  CBC_REPORT_TESTS,
  getCbcHeading,
  getCbcParameters,
  getCbcVariant,
};
