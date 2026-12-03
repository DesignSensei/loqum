// config/employerTypes.js

module.exports = [
  {
    value: "pharmacy",
    label: "Pharmacy",
    description: "Retail or community pharmacy",
    icon: "ki-address-book",
    enabled: true,
  },
  {
    value: "clinic",
    label: "Clinic",
    description: "Outpatient clinic",
    icon: "ki-clinic",
    enabled: false,
  },
  {
    value: "hospital",
    label: "Hospital",
    description: "Inpatient or specialist hospital",
    icon: "ki-hospital",
    enabled: false,
  },
  {
    value: "laboratory",
    label: "Laboratory",
    description: "Diagnostic or research laboratory",
    icon: "ki-flask",
    enabled: false,
  },
];
