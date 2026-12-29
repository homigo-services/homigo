import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import type { LocationArea } from "./types";

export function mainAreaMenu(
  lang: CustomerPreferredLanguage,
  cityName: string,
  pincode: string,
  areas: LocationArea[],
): string {
  const other = areas.length + 1;
  const lines = areas.map((area, index) => `${index + 1}. ${area.name}`);
  const copy = {
    en: `PIN ${pincode} is ${cityName}.\n\nSelect your main area:\n${lines.join("\n")}${lines.length ? "\n" : ""}${other}. Other Area`,
    mr: `पिन ${pincode} हे ${cityName} आहे.\n\nतुमचा मुख्य परिसर निवडा:\n${lines.join("\n")}${lines.length ? "\n" : ""}${other}. इतर परिसर`,
    hi: `पिन ${pincode} ${cityName} है।\n\nअपना मुख्य इलाका चुनें:\n${lines.join("\n")}${lines.length ? "\n" : ""}${other}. अन्य इलाका`,
  };
  return copy[lang];
}

export function subAreaMenu(
  lang: CustomerPreferredLanguage,
  areas: LocationArea[],
): string {
  const other = areas.length + 1;
  const skip = areas.length + 2;
  const lines = areas.map((area, index) => `${index + 1}. ${area.name}`);
  const copy = {
    en: `Select a sub-area, colony, or society:\n${lines.join("\n")}${lines.length ? "\n" : ""}${other}. Other Area\n${skip}. Skip`,
    mr: `उप-परिसर, कॉलनी किंवा सोसायटी निवडा:\n${lines.join("\n")}${lines.length ? "\n" : ""}${other}. इतर परिसर\n${skip}. वगळा`,
    hi: `उप-इलाका, कॉलोनी या सोसाइटी चुनें:\n${lines.join("\n")}${lines.length ? "\n" : ""}${other}. अन्य इलाका\n${skip}. छोड़ें`,
  };
  return copy[lang];
}

export const ASK_OTHER_AREA: Record<CustomerPreferredLanguage, string> = {
  en: "Please type the area, colony, or society name.",
  mr: "कृपया परिसर, कॉलनी किंवा सोसायटीचे नाव लिहा.",
  hi: "कृपया इलाका, कॉलोनी या सोसाइटी का नाम लिखें।",
};

export const ASK_LANDMARK: Record<CustomerPreferredLanguage, string> = {
  en: "Please send a nearby landmark.",
  mr: "कृपया जवळची खूण पाठवा.",
  hi: "कृपया पास का लैंडमार्क भेजें।",
};

export const AREA_VERIFICATION_PENDING: Record<
  CustomerPreferredLanguage,
  string
> = {
  en: "Your area is pending verification. The booking request is saved. A worker will be assigned only after the area is approved.",
  mr: "तुमचा परिसर पडताळणीसाठी प्रलंबित आहे. बुकिंग विनंती जतन झाली आहे. परिसर मंजूर झाल्यावरच कामगार नियुक्त केला जाईल.",
  hi: "आपका इलाका सत्यापन के लिए लंबित है। बुकिंग अनुरोध सेव हो गया है। इलाका मंजूर होने के बाद ही कर्मचारी नियुक्त होगा।",
};

export function areaVerificationRejected(
  lang: CustomerPreferredLanguage,
  reason: string,
): string {
  const copy = {
    en: `Your area could not be approved. Reason: ${reason}`,
    mr: `तुमचा परिसर मंजूर होऊ शकला नाही. कारण: ${reason}`,
    hi: `आपका इलाका मंजूर नहीं हो सका। कारण: ${reason}`,
  };
  return copy[lang];
}
