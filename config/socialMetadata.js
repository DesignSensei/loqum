// config/socialMetadata.js

const isDemo = process.env.APP_ENV === "demo";

const baseUrl = (
  process.env.APP_BASE_URL || (isDemo ? "https://demo.findloqum.com" : "https://app.findloqum.com")
)
  .trim()
  .replace(/\/+$/, "");

const socialMetadata = Object.freeze({
  siteName: "Loqum",

  title: isDemo
    ? "Loqum Demo - Healthcare Staffing Made Simple"
    : "Loqum - Healthcare Staffing Made Simple",

  description: isDemo
    ? "Explore Loqum, a healthcare staffing marketplace connecting employers with verified professionals for locum shifts, temporary placements and permanent jobs."
    : "Loqum connects healthcare employers with verified professionals across Nigeria for locum shifts, temporary placements and permanent jobs.",

  url: `${baseUrl}/`,

  type: "website",

  locale: "en_NG",

  image: "https://findloqum.com/assets/images/loqum-og.png",

  imageType: "image/png",

  imageAlt: "Loqum - Healthcare staffing marketplace in Nigeria",

  twitterCard: "summary_large_image",

  author: "Loqum Solutions Limited",

  themeColor: "#6A23FF",
});

module.exports = socialMetadata;
