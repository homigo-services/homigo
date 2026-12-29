import type { CustomerPreferredLanguage } from "@/lib/customers/types";
import type { CalculatedBookingAmounts } from "@/lib/rate-cards/calculator";
import { isCashOnlyPilotEnabled } from "@/lib/env/runtime";
import { formatCurrency } from "@/lib/bookings/helpers";
import {
  bookingDateOptions,
  formatCustomerTimeSlotLabel,
  formatDisplayDate,
  formatIsoAsDdMmYyyy,
  formatSlotDisplayLabel,
  getAvailableSlotsForDate,
  TIME_SLOTS,
} from "./slots";
import {
  homigoRateCardTitle,
  HOMIGO_CASH_PAYMENT_AMOUNT,
  HOMIGO_UPI_DISCOUNT,
  HOMIGO_UPI_PAYMENT_AMOUNT,
} from "./homigo-services";

export const CONVERSATION_EXPIRED_RESTART: Record<CustomerPreferredLanguage, string> = {
  en: "Your previous chat expired after 30 minutes of inactivity. Please start again from the main menu.",
  mr: "३० मिनिटे निष्क्रिय राहिल्यामुळे तुमचे आधीचे संभाषण बंद झाले आहे. कृपया मुख्य मेनूमधून पुन्हा सुरू करा.",
  hi: "30 मिनट तक कोई जवाब न मिलने पर पिछली बातचीत बंद हो गई है। कृपया मुख्य मेनू से फिर शुरू करें।",
};

export const GENERIC_ERROR: Record<CustomerPreferredLanguage, string> = {
  en: "😕 Sorry, something got stuck.\n\nPlease try again. 😊",
  mr: "😕 क्षमस्व! काहीतरी अडचण आली आहे.\n\nकृपया पुन्हा प्रयत्न करा. 😊",
  hi: "😕 क्षमा करें! कुछ अड़चन आ गई है।\n\nकृपया फिर कोशिश करें। 😊",
};

export const INVALID_SERVICE_SELECTION: Record<CustomerPreferredLanguage, string> = {
  en: "Invalid selection. Please reply with a number from the service list.",
  mr: "चुकीची निवड. कृपया सेवा यादीतील क्रमांक पाठवा.",
  hi: "गलत चयन। कृपया सेवा सूची में से क्रमांक भेजें।",
};

export const ASK_OTHER_SERVICE_NAME: Record<CustomerPreferredLanguage, string> = {
  en: "Please type the service name.",
  mr: "कृपया सेवेचे नाव लिहा.",
  hi: "कृपया सेवा का नाम लिखें।",
};

export const EMPTY_OTHER_SERVICE_NAME: Record<CustomerPreferredLanguage, string> = {
  en: "Please enter the service name. It cannot be empty.",
  mr: "कृपया सेवेचे नाव लिहा. ते रिकामे असू शकत नाही.",
  hi: "कृपया सेवा का नाम लिखें। यह खाली नहीं हो सकता।",
};

export const CUSTOM_SERVICE_SAVED: Record<CustomerPreferredLanguage, string> = {
  en: "Your request is saved. Homigo will review this service and contact you.",
  mr: "तुमची विनंती जतन झाली आहे. Homigo ही सेवा तपासेल आणि तुमच्याशी संपर्क साधेल.",
  hi: "आपका अनुरोध सेव हो गया है। Homigo इस सेवा की समीक्षा करेगा और आपसे संपर्क करेगा।",
};

export const COLLECT_AREA: Record<CustomerPreferredLanguage, string> = {
  en: "Please send your area or locality.",
  mr: "कृपया तुमचा परिसर पाठवा.",
  hi: "कृपया अपना इलाका भेजें।",
};

export const COLLECT_PINCODE: Record<CustomerPreferredLanguage, string> = {
  en: "Please send the 6-digit pincode.",
  mr: "कृपया ६ अंकी पिनकोड पाठवा.",
  hi: "कृपया 6 अंकों का पिनकोड भेजें।",
};

export const ASK_PROBLEM: Record<CustomerPreferredLanguage, string> = {
  en: "Please describe the problem in a few words. For example: bathroom tap is leaking.",
  mr: "नक्की! कृपया समस्या थोडक्यात सांगा. उदाहरण: बाथरूमचा नळ गळतो आहे.",
  hi: "ठीक है। कृपया समस्या संक्षेप में बताएं। उदाहरण: बाथरूम का नल लीक हो रहा है।",
};

export const COLLECT_AREA_AND_PINCODE: Record<CustomerPreferredLanguage, string> = {
  en: "Please send your area and 6-digit pincode.\nExample: Palghar, 401404",
  mr: "कृपया तुमचा परिसर आणि ६ अंकी पिनकोड पाठवा.\nउदाहरण: पालघर, 401404",
  hi: "कृपया अपना इलाका और 6 अंकों का पिनकोड भेजें।\nउदाहरण: पालघर, 401404",
};

export const ASK_BROAD_AREA: Record<CustomerPreferredLanguage, string> = {
  en: "Please send a more specific area, not the whole city.",
  mr: "कृपया संपूर्ण शहराऐवजी अधिक स्पष्ट परिसर पाठवा.",
  hi: "कृपया पूरे शहर की जगह अपना स्पष्ट इलाका भेजें।",
};

export const ASK_MISSING_PINCODE: Record<CustomerPreferredLanguage, string> = {
  en: "Please add the 6-digit pincode to your address.",
  mr: "कृपया पत्त्यात ६ अंकी पिनकोडही पाठवा.",
  hi: "कृपया पते में 6 अंकों का पिनकोड भी भेजें।",
};

export const ASK_COMPLETE_ADDRESS: Record<CustomerPreferredLanguage, string> = {
  en: "Please send your complete service address: flat or house number, building or society, area and 6-digit pincode.",
  mr: "कृपया पूर्ण सेवा पत्ता पाठवा: फ्लॅट किंवा घर क्रमांक, इमारत किंवा सोसायटी, परिसर आणि ६ अंकी पिनकोड.",
  hi: "कृपया पूरा सेवा पता भेजें: फ्लैट या घर नंबर, बिल्डिंग या सोसाइटी, इलाका और 6 अंकों का पिनकोड।",
};

export const ASK_COMPLETE_ADDRESS_SHORT: Record<CustomerPreferredLanguage, string> = {
  en: "Please send your complete address with area and 6-digit pincode.",
  mr: "कृपया परिसर आणि ६ अंकी पिनकोडासह पूर्ण पत्ता पाठवा.",
  hi: "कृपया इलाके और 6 अंकों के पिनकोड के साथ पूरा पता भेजें।",
};

export const SAVED_ADDRESS_MISSING_PIN: Record<CustomerPreferredLanguage, string> = {
  en: "Your saved address is missing the pincode. Please send the 6-digit pincode.",
  mr: "जतन केलेल्या पत्त्यात पिनकोड नाही. कृपया ६ अंकी पिनकोड पाठवा.",
  hi: "सहेजे हुए पते में पिनकोड नहीं है। कृपया 6 अंकों का पिनकोड भेजें।",
};

export const SAVED_ADDRESS_BROAD_AREA: Record<CustomerPreferredLanguage, string> = {
  en: "Your saved address needs a more specific locality. Please send your area.",
  mr: "जतन केलेल्या पत्त्यात अधिक स्पष्ट परिसर हवा आहे. कृपया तुमचा परिसर पाठवा.",
  hi: "सहेजे हुए पते में और स्पष्ट इलाका चाहिए। कृपया अपना इलाका भेजें।",
};

export const ASK_FLAT_AND_BUILDING: Record<CustomerPreferredLanguage, string> = {
  en: "Please send your flat or house number and building or society name.",
  mr: "कृपया फ्लॅट किंवा घर क्रमांक आणि इमारत किंवा सोसायटीचे नाव पाठवा.",
  hi: "कृपया फ्लैट या घर नंबर और बिल्डिंग या सोसाइटी का नाम भेजें।",
};

export function ackFlatCaptured(
  lang: CustomerPreferredLanguage,
  flat: string,
): string {
  const templates = {
    en: `Flat or house number ${flat} saved. Please send the building or society name.`,
    mr: `फ्लॅट किंवा घर क्रमांक ${flat} नोंदवला. कृपया इमारत किंवा सोसायटीचे नाव पाठवा.`,
    hi: `फ्लैट या घर नंबर ${flat} सहेज लिया है। कृपया बिल्डिंग या सोसाइटी का नाम भेजें।`,
  };
  return templates[lang];
}

export function ackFlatNoted(lang: CustomerPreferredLanguage, flat: string): string {
  const templates = {
    en: `Flat or house number ${flat} saved.`,
    mr: `फ्लॅट किंवा घर क्रमांक ${flat} नोंदवला.`,
    hi: `फ्लैट या घर नंबर ${flat} सहेज लिया है।`,
  };
  return templates[lang];
}

export function ackBuildingNoted(
  lang: CustomerPreferredLanguage,
  building: string,
): string {
  const templates = {
    en: `${building} saved as the building or society.`,
    mr: `इमारत किंवा सोसायटी ${building} नोंदवली.`,
    hi: `बिल्डिंग या सोसाइटी ${building} सहेज ली है।`,
  };
  return templates[lang];
}

export function ackBuildingComplete(
  lang: CustomerPreferredLanguage,
  building: string,
): string {
  const templates = {
    en: `${building} saved as the building or society. The address is complete.`,
    mr: `इमारत किंवा सोसायटी ${building} नोंदवली. पत्ता पूर्ण आहे.`,
    hi: `बिल्डिंग या सोसाइटी ${building} सहेज ली है। पता पूरा है।`,
  };
  return templates[lang];
}

export function ackBuildingCaptured(
  lang: CustomerPreferredLanguage,
  building: string,
): string {
  const templates = {
    en: `Building or society ${building} saved. Please send the flat or house number.`,
    mr: `इमारत किंवा सोसायटी ${building} नोंदवली. कृपया फ्लॅट किंवा घर क्रमांक पाठवा.`,
    hi: `बिल्डिंग या सोसाइटी ${building} सहेज ली है। कृपया फ्लैट या घर नंबर भेजें।`,
  };
  return templates[lang];
}

export function ackAreaCaptured(lang: CustomerPreferredLanguage, area: string): string {
  const templates = {
    en: `${area} saved. Please send the 6-digit pincode.`,
    mr: `${area} नोंदवला. कृपया ६ अंकी पिनकोड पाठवा.`,
    hi: `${area} सहेज लिया है। कृपया 6 अंकों का पिनकोड भेजें।`,
  };
  return templates[lang];
}

export function ackPincodeCaptured(
  lang: CustomerPreferredLanguage,
  pincode: string,
): string {
  const templates = {
    en: `Pincode ${pincode} saved. Please send your area.`,
    mr: `पिनकोड ${pincode} नोंदवला. कृपया तुमचा परिसर पाठवा.`,
    hi: `पिनकोड ${pincode} सहेज लिया है। कृपया अपना इलाका भेजें।`,
  };
  return templates[lang];
}

export function ackAreaAndPincodeCaptured(
  lang: CustomerPreferredLanguage,
  area: string,
  pincode: string,
): string {
  const templates = {
    en: `${area} and pincode ${pincode} saved. Please send your flat or house number and building or society name.`,
    mr: `${area} आणि पिनकोड ${pincode} नोंदवला. कृपया फ्लॅट किंवा घर क्रमांक आणि इमारत किंवा सोसायटीचे नाव पाठवा.`,
    hi: `${area} और पिनकोड ${pincode} सहेज लिया है। कृपया फ्लैट या घर नंबर और बिल्डिंग या सोसाइटी का नाम भेजें।`,
  };
  return templates[lang];
}

export function ackLocationAskBuildingOnly(
  lang: CustomerPreferredLanguage,
  area: string,
  pincode: string,
): string {
  const templates = {
    en: `${area} and pincode ${pincode} saved. Please send the building or society name.`,
    mr: `${area} आणि पिनकोड ${pincode} नोंदवला. कृपया इमारत किंवा सोसायटीचे नाव पाठवा.`,
    hi: `${area} और पिनकोड ${pincode} सहेज लिया है। कृपया बिल्डिंग या सोसाइटी का नाम भेजें।`,
  };
  return templates[lang];
}

export function ackLocationAskFlatOnly(
  lang: CustomerPreferredLanguage,
  area: string,
  pincode: string,
): string {
  const templates = {
    en: `${area} and pincode ${pincode} saved. Please send only the flat or house number.`,
    mr: `${area} आणि पिनकोड ${pincode} नोंदवला. कृपया फक्त फ्लॅट किंवा घर क्रमांक पाठवा.`,
    hi: `${area} और पिनकोड ${pincode} सहेज लिया है। कृपया केवल फ्लैट या घर नंबर भेजें।`,
  };
  return templates[lang];
}

export function ackServiceCaptured(
  lang: CustomerPreferredLanguage,
  serviceName: string,
): string {
  const templates = {
    en: `We will book ${serviceName}.`,
    mr: `आम्ही ${serviceName} ची बुकिंग करू.`,
    hi: `हम ${serviceName} की बुकिंग करेंगे।`,
  };
  return templates[lang];
}

export function ackScheduleNoted(lang: CustomerPreferredLanguage): string {
  const templates = {
    en: "The date and time have been noted.",
    mr: "तारीख आणि वेळ नोंदवली आहे.",
    hi: "तारीख और समय दर्ज कर लिया है।",
  };
  return templates[lang];
}

export const ASK_BUILDING_ONLY: Record<CustomerPreferredLanguage, string> = {
  en: "Please send the building or society name to complete the address.",
  mr: "पत्ता पूर्ण करण्यासाठी इमारत किंवा सोसायटीचे नाव पाठवा.",
  hi: "पता पूरा करने के लिए बिल्डिंग या सोसाइटी का नाम भेजें।",
};

export const ASK_FLAT_ONLY: Record<CustomerPreferredLanguage, string> = {
  en: "Please send the flat or house number as well.",
  mr: "कृपया फ्लॅट किंवा घर क्रमांकही पाठवा.",
  hi: "कृपया फ्लैट या घर नंबर भी भेजें।",
};

export function askVisitDetailsKnown(
  lang: CustomerPreferredLanguage,
  area: string,
  pincode: string,
): string {
  const templates = {
    en: `${area} and pincode ${pincode} are noted. Please send your flat or house number and building or society name.`,
    mr: `${area} आणि पिनकोड ${pincode} नोंदवला आहे. कृपया फ्लॅट किंवा घर क्रमांक आणि इमारत किंवा सोसायटीचे नाव पाठवा.`,
    hi: `${area} और पिनकोड ${pincode} दर्ज हो गया है। कृपया फ्लैट या घर नंबर और बिल्डिंग या सोसाइटी का नाम भेजें।`,
  };
  return templates[lang];
}

export function askBuildingKnown(
  lang: CustomerPreferredLanguage,
  area: string,
  pincode: string,
): string {
  const templates = {
    en: `${area} and pincode ${pincode} are noted. Please send the building or society name.`,
    mr: `${area} आणि पिनकोड ${pincode} नोंदवला आहे. कृपया इमारत किंवा सोसायटीचे नाव पाठवा.`,
    hi: `${area} और पिनकोड ${pincode} दर्ज हो गया है। कृपया बिल्डिंग या सोसाइटी का नाम भेजें।`,
  };
  return templates[lang];
}

export function updatedLocationAck(
  lang: CustomerPreferredLanguage,
  area: string,
  pincode?: string,
): string {
  if (pincode) {
    const both = {
      en: `Location updated to ${area} and pincode ${pincode}.`,
      mr: `परिसर ${area} आणि पिनकोड ${pincode} असा अद्ययावत केला आहे.`,
      hi: `इलाका ${area} और पिनकोड ${pincode} बदल दिया है।`,
    };
    return both[lang];
  }
  const areaOnly = {
    en: `Location updated to ${area}.`,
    mr: `परिसर ${area} असा अद्ययावत केला आहे.`,
    hi: `इलाका ${area} बदल दिया है।`,
  };
  return areaOnly[lang];
}

export const COLLECT_ADDRESS: Record<CustomerPreferredLanguage, string> = {
  en: "Area and pincode are saved. Please send your flat or house number and building or society name.",
  mr: "परिसर आणि पिनकोड नोंदवले आहेत. कृपया फ्लॅट किंवा घर क्रमांक आणि इमारत किंवा सोसायटीचे नाव पाठवा.",
  hi: "इलाका और पिनकोड सहेज लिया है। कृपया फ्लैट या घर नंबर और बिल्डिंग या सोसाइटी का नाम भेजें।",
};

export const ASK_PREVIOUS_ADDRESS: Record<CustomerPreferredLanguage, string> = {
  en: "Choose an address option:\n\n1. Confirm saved address\n2. Change saved address\n3. Add a new address",
  mr: "पत्त्याचा पर्याय निवडा:\n\n1. जतन केलेला पत्ता मान्य करा\n2. जतन केलेला पत्ता बदला\n3. नवीन पत्ता जोडा",
  hi: "पते का विकल्प चुनें:\n\n1. सेव किया पता पुष्टि करें\n2. सेव किया पता बदलें\n3. नया पता जोड़ें",
};

export const ASK_NEW_COMPLETE_ADDRESS: Record<CustomerPreferredLanguage, string> = {
  en: "Please send your complete new address with flat or house number, building or society, area and 6-digit pincode.",
  mr: "कृपया नवीन पूर्ण पत्ता पाठवा: फ्लॅट किंवा घर क्रमांक, इमारत किंवा सोसायटी, परिसर आणि ६ अंकी पिनकोड.",
  hi: "कृपया नया पूरा पता भेजें: फ्लैट या घर नंबर, बिल्डिंग या सोसाइटी, इलाका और 6 अंकों का पिनकोड।",
};

export const SAVED_ADDRESS_INCOMPLETE: Record<CustomerPreferredLanguage, string> = {
  en: "Your previous address is incomplete. Please send the complete address, area and 6-digit pincode.",
  mr: "तुमचा मागील पत्ता अपूर्ण आहे. कृपया पूर्ण पत्ता, परिसर आणि ६ अंकी पिनकोड पाठवा.",
  hi: "आपका पिछला पता अधूरा है। कृपया पूरा पता, इलाका और 6 अंकों का पिनकोड भेजें।",
};

export const ASK_ALMOST_COMPLETE: Record<CustomerPreferredLanguage, string> = {
  en: "The address is almost complete. Please send the area and 6-digit pincode.",
  mr: "पत्ता जवळपास पूर्ण आहे. कृपया परिसर आणि ६ अंकी पिनकोड पाठवा.",
  hi: "पता लगभग पूरा है। कृपया इलाका और 6 अंकों का पिनकोड भेजें।",
};

export const INVALID_PINCODE: Record<CustomerPreferredLanguage, string> = {
  en: "That is not a valid 6-digit pincode. Please send a 6-digit pincode.\nExample: 401404",
  mr: "हा योग्य ६ अंकी पिनकोड नाही. कृपया ६ अंकी पिनकोड पाठवा.\nउदाहरण: 401404",
  hi: "यह सही 6 अंकों का पिनकोड नहीं है। कृपया 6 अंकों का पिनकोड भेजें।\nउदाहरण: 401404",
};

export const NOT_MAHARASHTRA_PINCODE: Record<CustomerPreferredLanguage, string> = {
  en: "Sorry, we have not started our services in your area yet. We will be available soon. Thank you.",
  hi: "क्षमा करें, हमने अभी आपके क्षेत्र में अपनी सेवाएं शुरू नहीं की हैं। हम जल्द ही उपलब्ध होंगे। धन्यवाद।",
  mr: "क्षमस्व, आम्ही अजून तुमच्या परिसरात सेवा सुरू केलेली नाही. आम्ही लवकरच सेवा सुरू करू. धन्यवाद.",
};

export const SERVICE_AREA_UNAVAILABLE: Record<CustomerPreferredLanguage, string> = {
  en: "Sorry, we have not started our services in your area yet. We will be available soon. Thank you.",
  hi: "क्षमा करें, हमने अभी आपके क्षेत्र में अपनी सेवाएं शुरू नहीं की हैं। हम जल्द ही उपलब्ध होंगे। धन्यवाद।",
  mr: "क्षमस्व, आम्ही अजून तुमच्या परिसरात सेवा सुरू केलेली नाही. आम्ही लवकरच सेवा सुरू करू. धन्यवाद.",
};

export const OUT_OF_SERVICE_RECOVERY: Record<CustomerPreferredLanguage, string> = {
  en: "The previous location is outside our service area. Please send a new service address, area or 6-digit pincode if you want to continue.",
  hi: "पिछला स्थान हमारे सेवा क्षेत्र से बाहर है। जारी रखने के लिए कृपया नया सेवा पता, इलाका या 6 अंकों का पिनकोड भेजें।",
  mr: "मागील परिसर आमच्या सेवा क्षेत्राबाहेर आहे. पुढे जाण्यासाठी कृपया नवीन सेवा पत्ता, परिसर किंवा ६ अंकी पिनकोड पाठवा.",
};

export const ASK_SERVICE_LOCATION: Record<CustomerPreferredLanguage, string> = {
  en: "Please send your service address, area or 6-digit pincode.",
  hi: "कृपया अपना सेवा पता, इलाका या 6 अंकों का पिनकोड भेजें।",
  mr: "कृपया तुमचा सेवा पत्ता, परिसर किंवा ६ अंकी पिनकोड पाठवा.",
};

export const PINCODE_AREA_MISMATCH: Record<CustomerPreferredLanguage, string> = {
  en: "That area and pincode do not match. Please send the correct area and its 6-digit pincode.\nExample: Palghar 401404",
  mr: "हा परिसर आणि पिनकोड जुळत नाहीत. कृपया योग्य परिसर आणि त्याचा ६ अंकी पिनकोड पाठवा.\nउदाहरण: पालघर 401404",
  hi: "यह इलाका और पिनकोड मेल नहीं खाते। कृपया सही इलाका और उसका 6 अंकों का पिनकोड भेजें।\nउदाहरण: पालघर 401404",
};

export const ACK_LOCATION: Record<CustomerPreferredLanguage, string> = {
  en: "Your location details are saved.",
  mr: "तुमचा परिसर नोंदवला आहे.",
  hi: "आपका इलाका दर्ज हो गया है।",
};

export const ACK_ADDRESS: Record<CustomerPreferredLanguage, string> = {
  en: "The address is complete. We will continue the booking.",
  mr: "पत्ता पूर्ण आहे. बुकिंग पुढे नेतो.",
  hi: "पता पूरा है। बुकिंग आगे बढ़ाते हैं।",
};

export const ACK_OUT_OF_ORDER: Record<CustomerPreferredLanguage, string> = {
  en: "I can help with that.",
  mr: "मी यात मदत करेन.",
  hi: "मैं इसमें मदद करूँगा।",
};

export const ACK_NOTED: Record<CustomerPreferredLanguage, string> = {
  en: "Noted.",
  mr: "नोंदवले.",
  hi: "दर्ज कर लिया।",
};

export function updatedPincodeAck(
  lang: CustomerPreferredLanguage,
  pincode: string,
): string {
  const templates = {
    en: `Pincode updated to ${pincode}.`,
    mr: `पिनकोड ${pincode} ने अद्ययावत केला आहे.`,
    hi: `पिनकोड ${pincode} बदल दिया है।`,
  };
  return templates[lang];
}

export const NO_SLOTS_TODAY: Record<CustomerPreferredLanguage, string> = {
  en: "No time slots are available for today. Please choose another date.",
  mr: "आज कोणतेही वेळ स्लॉट उपलब्ध नाहीत. कृपया दुसरी तारीख निवडा.",
  hi: "आज कोई समय स्लॉट उपलब्ध नहीं है। कृपया दूसरी तारीख चुनें।",
};

export const SLOT_EXPIRED: Record<CustomerPreferredLanguage, string> = {
  en: "That time slot has already started or passed. Please choose another slot.",
  mr: "हा वेळ स्लॉट आधीच सुरू झाला आहे किंवा संपला आहे. कृपया दुसरा स्लॉट निवडा.",
  hi: "वह समय स्लॉट पहले ही शुरू हो चुका है या समाप्त हो गया है। कृपया दूसरा स्लॉट चुनें।",
};

export const BOOKING_SLOT_EXPIRED: Record<CustomerPreferredLanguage, string> = {
  en: "This booking time is no longer available. Please select a new date and time slot.",
  mr: "ही बुकिंग वेळ आता उपलब्ध नाही. कृपया नवीन तारीख आणि वेळ स्लॉट निवडा.",
  hi: "यह बुकिंग समय अब उपलब्ध नहीं है। कृपया नई तारीख और समय स्लॉट चुनें।",
};

export function selectedSlotPassedMessage(
  lang: CustomerPreferredLanguage,
  slotValue?: string | null,
): string {
  const label = formatCustomerTimeSlotLabel(slotValue, lang);
  if (!slotValue?.trim() || label === "—") return SLOT_EXPIRED[lang];
  const templates: Record<CustomerPreferredLanguage, string> = {
    en: `Your selected ${label} slot has already passed.\nPlease choose a new available time.`,
    mr: `तुमचा निवडलेला ${label} स्लॉट आता निघून गेला आहे.\nकृपया नवीन उपलब्ध वेळ निवडा.`,
    hi: `आपका चुना हुआ ${label} स्लॉट अब निकल चुका है।\nकृपया नया उपलब्ध समय चुनें।`,
  };
  return templates[lang];
}

export function selectedDatePassedMessage(lang: CustomerPreferredLanguage): string {
  return {
    en: "Your previously selected date has already passed.\nPlease choose a new date.",
    mr: "तुमची आधी निवडलेली तारीख आता निघून गेली आहे.\nकृपया नवीन तारीख निवडा.",
    hi: "आपकी पहले चुनी तारीख अब निकल चुकी है।\nकृपया नई तारीख चुनें।",
  }[lang];
}

export function dateSelectionPrompt(
  lang: CustomerPreferredLanguage,
  now = new Date(),
): string {
  const options = bookingDateOptions(now, lang);
  const lines = options.map((o) => `${o.index}. ${o.label}`);

  const templates = {
    mr: `📅 तुमच्यासाठी सोयीची तारीख निवडा.\n\n${lines.join("\n")}`,
    hi: `📅 अपने लिए सुविधाजनक तारीख चुनें।\n\n${lines.join("\n")}`,
    en: `📅 Choose a convenient date.\n\n${lines.join("\n")}`,
  };

  return templates[lang];
}

export const INVALID_DATE: Record<CustomerPreferredLanguage, string> = {
  en: "That date is not available. Please choose a date within the next 7 days.",
  mr: "ही तारीख उपलब्ध नाही. कृपया पुढील 7 दिवसांतील तारीख निवडा.",
  hi: "यह तारीख उपलब्ध नहीं है। कृपया अगले 7 दिनों में से तारीख चुनें।",
};

export const CUSTOM_DATE_INSTRUCTION: Record<CustomerPreferredLanguage, string> = {
  en: `Please send the date in DD-MM-YYYY format (for example: ${formatIsoAsDdMmYyyy(bookingDateOptions()[0]?.iso ?? "01-01-2026")}).\nBookings are available for the next 7 days only.`,
  mr: `कृपया तारीख DD-MM-YYYY या स्वरूपात पाठवा.\nबुकिंग फक्त पुढील 7 दिवसांसाठी उपलब्ध आहे.`,
  hi: `कृपया तारीख DD-MM-YYYY प्रारूप में भेजें।\nबुकिंग केवल अगले 7 दिनों के लिए उपलब्ध है।`,
};

export function savedAddressConfirmationMessage(
  lang: CustomerPreferredLanguage,
  _input?: { area: string; pincode: string; addressLine: string },
): string {
  return ASK_PREVIOUS_ADDRESS[lang];
}

export function addressConsistencyMessage(
  lang: CustomerPreferredLanguage,
  input: { savedArea: string; currentArea: string; currentPincode: string },
): string {
  const templates = {
    en: `Your previous address is in ${input.savedArea}, but you selected ${input.currentArea} with pincode ${input.currentPincode}. Use the previous address or send a new one?\n\n1. Previous address\n2. New address`,
    hi: `आपका पिछला पता ${input.savedArea} में है, लेकिन आपने ${input.currentArea} पिनकोड ${input.currentPincode} चुना है। पिछला पता इस्तेमाल करें या नया पता भेजें?\n\n1. पिछला पता\n2. नया पता`,
    mr: `तुमचा मागील पत्ता ${input.savedArea} मध्ये आहे, पण तुम्ही ${input.currentArea} पिनकोड ${input.currentPincode} निवडला आहे. मागील पत्ता वापरायचा की नवीन पत्ता द्यायचा?\n\n1. मागील पत्ता\n2. नवीन पत्ता`,
  };
  return templates[lang];
}

export const INVALID_ADDRESS_CONFIRM_REPLY: Record<CustomerPreferredLanguage, string> = {
  en: "Please reply with 1 - Yes to use this address or 2 - No to enter a new address.",
  mr: "हा पत्ता वापरण्यासाठी 1 - हो किंवा नवीन पत्ता देण्यासाठी 2 - नाही पाठवा.",
  hi: "इस पते के लिए 1 - हाँ या नया पता दर्ज करने के लिए 2 - नहीं भेजें।",
};

export const CLARIFY_UNKNOWN: Record<CustomerPreferredLanguage, string> = {
  en: "I did not understand that. Do you want to book a service, change a booking, or cancel it?",
  mr: "समजले नाही. तुम्हाला सेवा बुक करायची आहे, बुकिंग बदलायची आहे की रद्द करायची आहे?",
  hi: "समझ नहीं आया। क्या आप सेवा बुक करना, बुकिंग बदलना या रद्द करना चाहते हैं?",
};

export const FAQ_RATE: Record<CustomerPreferredLanguage, string> = {
  en: "I will share the exact Homigo rate after you choose a service, date and time. The amount is shown on the rate card before you confirm.",
  mr: "सेवा, तारीख आणि वेळ निवडल्यानंतर मी नेमका Homigo दर सांगेन. पुष्टी करण्यापूर्वी रेट कार्ड दिसेल.",
  hi: "सेवा, तारीख और समय चुनने के बाद मैं सही Homigo दर बताऊँगा। पुष्टि से पहले रेट कार्ड दिखेगा।",
};

export const FAQ_PAYMENT: Record<CustomerPreferredLanguage, string> = {
  en: "Homigo collects the approved service bill after the work is finished and the completion code is verified. If the technician visits and no service work is done, the visit charge is ₹300 after you confirm.",
  mr: "काम संपल्यावर आणि पूर्णतेचा कोड तपासल्यावर Homigo मंजूर सेवा बिल घेतो. तंत्रज्ञ आले आणि सेवा काम झाले नाही, तर तुम्ही पुष्टी केल्यानंतर भेट शुल्क ₹300 आहे.",
  hi: "काम पूरा होने और पूरा होने का कोड जाँचने के बाद Homigo मंजूर सेवा बिल लेता है। अगर तकनीशियन आए और सेवा कार्य नहीं हुआ, तो आपकी पुष्टि के बाद विज़िट शुल्क ₹300 है।",
};

export const FAQ_WORKER: Record<CustomerPreferredLanguage, string> = {
  en: "Once a nearby worker accepts, I will send their details here. If matching is already in progress, please wait for the next update.",
  mr: "जवळचा कामगार स्वीकारल्यावर मी तपशील येथे पाठवेन. मॅचिंग सुरू असेल तर पुढील अपडेटची प्रतीक्षा करा.",
  hi: "पास का कर्मचारी स्वीकार करने पर मैं विवरण यहाँ भेजूँगा। मैचिंग चल रही हो तो अगले अपडेट का इंतज़ार करें।",
};

export const FAQ_BOOKING_STATUS: Record<CustomerPreferredLanguage, string> = {
  en: "I can share your booking status after a worker is assigned. If matching is still in progress, please wait here.",
  mr: "कामगार नियुक्त झाल्यावर बुकिंग स्टेटस सांगू. मॅचिंग सुरू असेल तर येथे थांबा.",
  hi: "कर्मचारी नियुक्त होने पर बुकिंग स्टेटस बता सकता हूँ। मैचिंग चल रही हो तो यहाँ प्रतीक्षा करें।",
};

export const FAQ_GENERAL: Record<CustomerPreferredLanguage, string> = {
  en: "Ask me about Homigo booking, rates, payment, workers, or service area. To continue, send the next booking detail below.",
  mr: "Homigo बुकिंग, दर, पेमेंट, कामगार किंवा सेवा क्षेत्र विचारू शकता. पुढे जाण्यासाठी खालील माहिती पाठवा.",
  hi: "Homigo बुकिंग, दर, भुगतान, कर्मचारी या सेवा क्षेत्र पूछ सकते हैं। आगे बढ़ने के लिए नीचे की जानकारी भेजें।",
};

export const FAQ_RATE_INCLUDED: Record<CustomerPreferredLanguage, string> = {
  en: "The rate card covers the selected Homigo service visit. Extra parts or extra work, if needed, are confirmed before they are charged.",
  mr: "रेट कार्ड निवडलेल्या Homigo सेवा भेटीसाठी आहे. अतिरिक्त साहित्य किंवा काम लागले तर आधी पुष्टी केली जाते.",
  hi: "रेट कार्ड चुनी हुई Homigo सेवा विज़िट के लिए है। अतिरिक्त पार्ट्स या काम हो तो पहले पुष्टि की जाती है।",
};

export const FAQ_GO_BACK: Record<CustomerPreferredLanguage, string> = {
  en: "Sure — we can go back one step. Your other booking details stay saved.",
  mr: "ठीक आहे — एक पाऊल मागे जाऊ. इतर बुकिंग माहिती जशी आहे तशी राहील.",
  hi: "ठीक है — एक कदम पीछे जाते हैं। बाकी बुकिंग जानकारी वैसी ही रहेगी।",
};

export const FAQ_RESCHEDULE: Record<CustomerPreferredLanguage, string> = {
  en: "Please send the new date you want. Your service and address stay saved.",
  mr: "कृपया नवीन तारीख पाठवा. सेवा आणि पत्ता जसा आहे तसा राहील.",
  hi: "कृपया नई तारीख भेजें। सेवा और पता वैसे ही रहेंगे।",
};

export function faqServiceAvailabilityReply(
  lang: CustomerPreferredLanguage,
  city: string,
  input: {
    serviceName?: string | null;
    serviceInCatalog?: boolean;
    askedArea?: string | null;
    askedInService?: boolean;
  } = {},
): string {
  const service = String(input.serviceName ?? "").trim();
  const inCatalog = Boolean(input.serviceInCatalog && service);
  const asked = String(input.askedArea ?? "").trim();
  const inArea = Boolean(asked && input.askedInService);

  if (inCatalog && inArea) {
    const yes = {
      en: `Yes, Homigo offers ${service} in ${city}. You can continue the booking.`,
      mr: `हो, Homigo ${city} मध्ये ${service} सेवा देते. तुम्ही बुकिंग सुरू ठेवू शकता.`,
      hi: `हाँ, Homigo ${city} में ${service} सेवा देता है। आप बुकिंग जारी रख सकते हैं।`,
    };
    return yes[lang];
  }
  if (inCatalog && asked) {
    const noArea = {
      en: `Homigo offers ${service}, but we currently serve ${city} only. We have not started in ${asked} yet.`,
      mr: `Homigo ${service} सेवा देते, पण सध्या फक्त ${city} मध्ये. अजून ${asked} मध्ये सेवा सुरू नाही.`,
      hi: `Homigo ${service} सेवा देता है, लेकिन अभी केवल ${city} में। ${asked} में अभी सेवा शुरू नहीं हुई है।`,
    };
    return noArea[lang];
  }
  if (inCatalog) {
    const offered = {
      en: `Yes, Homigo offers ${service}. We currently serve ${city} city only.`,
      mr: `हो, Homigo ${service} सेवा देते. सध्या फक्त ${city} शहरात सेवा आहे.`,
      hi: `हाँ, Homigo ${service} सेवा देता है। अभी केवल ${city} शहर में सेवा है।`,
    };
    return offered[lang];
  }
  if (service && !inCatalog) {
    const missing = {
      en: `Homigo does not currently offer that service. We offer Plumber, Electrician, AC Installation / Repair, Carpenter, Geyser Service & Repair and Other in ${city} only.`,
      mr: `Homigo सध्या ती सेवा देत नाही. Plumber, Electrician, AC Installation / Repair, Carpenter, Geyser Service & Repair आणि Other फक्त ${city} मध्ये आहेत.`,
      hi: `Homigo अभी वह सेवा नहीं देता। Plumber, Electrician, AC Installation / Repair, Carpenter, Geyser Service & Repair और Other केवल ${city} में हैं।`,
    };
    return missing[lang];
  }
  return faqServiceAreaReply(lang, city, asked || null, input.askedInService);
}

export function faqServiceAreaReply(
  lang: CustomerPreferredLanguage,
  city: string,
  askedArea?: string | null,
  askedInService?: boolean,
): string {
  if (askedArea && askedInService) {
    const yes = {
      en: `Yes, Homigo currently serves ${city}. You can continue the booking.`,
      mr: `हो, Homigo सध्या ${city} मध्ये सेवा देते. तुम्ही बुकिंग सुरू ठेवू शकता.`,
      hi: `हाँ, Homigo अभी ${city} में सेवा देता है। आप बुकिंग जारी रख सकते हैं।`,
    };
    return yes[lang];
  }
  if (askedArea) {
    const no = {
      en: `Homigo has not started in ${askedArea} yet. We currently serve ${city} only.`,
      mr: `Homigo ने अजून ${askedArea} मध्ये सेवा सुरू केलेली नाही. सध्या फक्त ${city} मध्ये सेवा आहे.`,
      hi: `Homigo ने अभी ${askedArea} में सेवा शुरू नहीं की है। अभी केवल ${city} में सेवा है।`,
    };
    return no[lang];
  }
  const base = {
    en: `Homigo currently serves ${city} city only. Send a ${city} area or pincode to continue.`,
    mr: `Homigo सध्या फक्त ${city} शहरात सेवा देते. पुढे जाण्यासाठी ${city} परिसर किंवा पिनकोड पाठवा.`,
    hi: `Homigo अभी केवल ${city} शहर में सेवा देता है। आगे बढ़ने के लिए ${city} इलाका या पिनकोड भेजें।`,
  };
  return base[lang];
}

export const HELP_BOOKING: Record<CustomerPreferredLanguage, string> = {
  en: "I can help you book a Homigo service. Send the service you need, or reply with a number from the list. You can also share date, time and area in the same message.",
  mr: "Homigo सेवा बुक करण्यात मी मदत करेन. सेवा नाव किंवा यादीतील क्रमांक पाठवा. तारीख, वेळ आणि परिसर एकाच संदेशात पाठवू शकता.",
  hi: "मैं Homigo सेवा बुक करने में मदद कर सकता हूँ। सेवा का नाम या सूची से क्रमांक भेजें। तारीख, समय और इलाका एक ही संदेश में भेज सकते हैं।",
};

export const HERE_TO_HELP: Record<CustomerPreferredLanguage, string> = {
  en: "I am here to help with your Homigo booking.",
  mr: "मी तुमच्या Homigo बुकिंगसाठी येथे आहे.",
  hi: "मैं आपके Homigo बुकिंग में मदद के लिए यहाँ हूँ।",
};

export const IRRELEVANT_SHORT: Record<CustomerPreferredLanguage, string> = {
  en: "Please continue with the step below.",
  mr: "कृपया खालील पायरी पूर्ण करा.",
  hi: "कृपया नीचे दिया चरण पूरा करें।",
};

export const ADDRESS_FORMAT_HELP: Record<CustomerPreferredLanguage, string> = {
  en: "Please send your complete service address, including flat or house number, building or society, area and pincode.\n\nExample:\nFlat 404, ABC Society, Palghar, 401404",
  mr: "कृपया पूर्ण सेवा पत्ता पाठवा — फ्लॅट किंवा घर क्रमांक, इमारत किंवा सोसायटी, परिसर आणि पिनकोड.\n\nउदाहरण:\nफ्लॅट 404, ABC सोसायटी, पालघर, 401404",
  hi: "कृपया पूरा सेवा पता भेजें — फ्लैट या घर नंबर, बिल्डिंग या सोसाइटी, इलाका और पिनकोड।\n\nउदाहरण:\nफ्लैट 404, ABC सोसाइटी, पालघर, 401404",
};

export function notedLocationAck(
  lang: CustomerPreferredLanguage,
  area: string,
  pincode: string,
): string {
  const templates = {
    en: `Location noted as ${area}, ${pincode}.`,
    mr: `परिसर ${area}, ${pincode} नोंदवला आहे.`,
    hi: `इलाका ${area}, ${pincode} दर्ज कर लिया है।`,
  };
  return templates[lang];
}

export function capturedAddressConfirmationMessage(
  lang: CustomerPreferredLanguage,
  addressLine: string,
): string {
  const question = {
    en: "📍 Is this address correct?",
    mr: "📍 हा पत्ता बरोबर आहे का?",
    hi: "📍 क्या यह पता सही है?",
  };
  const choices = {
    en: "1. Yes, this is correct\n2. No, I want to edit it",
    mr: "1. हो, बरोबर आहे\n2. नाही, मी बदलू इच्छितो",
    hi: "1. हाँ, यह सही है\n2. नहीं, मैं बदलना चाहता हूँ",
  };
  return `${addressLine}\n\n${question[lang]}\n\n${choices[lang]}`;
}

export function serviceChangeConfirmMessage(
  lang: CustomerPreferredLanguage,
  currentName: string,
  nextName: string,
): string {
  const templates = {
    en: `The service will change from ${currentName} to ${nextName}.\n\n1. Confirm\n2. Keep ${currentName}`,
    mr: `सेवा ${currentName} वरून ${nextName} होईल.\n\n1. निश्चित करा\n2. ${currentName} ठेवा`,
    hi: `सेवा ${currentName} से ${nextName} हो जाएगी।\n\n1. पुष्टि करें\n2. ${currentName} रखें`,
  };
  return templates[lang];
}

export const BOOKING_CANCELLED: Record<CustomerPreferredLanguage, string> = {
  en: "Your booking has been cancelled. Send a service name anytime to start again.",
  mr: "तुमची बुकिंग रद्द केली आहे. पुन्हा सुरू करण्यासाठी सेवा नाव पाठवा.",
  hi: "आपकी बुकिंग रद्द कर दी गई है। फिर से शुरू करने के लिए सेवा का नाम भेजें।",
};

export const ASK_EDIT_WHICH_FIELD: Record<CustomerPreferredLanguage, string> = {
  en: "What would you like to change?\n\n1. Service\n2. Date\n3. Time\n4. Address",
  mr: "तुम्हाला काय बदलायचे आहे?\n\n1. सेवा\n2. तारीख\n3. वेळ\n4. पत्ता",
  hi: "आप क्या बदलना चाहते हैं?\n\n1. सेवा\n2. तारीख\n3. समय\n4. पता",
};

export const NO_SAVED_ADDRESS: Record<CustomerPreferredLanguage, string> = {
  en: "I do not have a previous address for you yet. Please send your complete address with flat or house number, building or society, area and 6-digit pincode.",
  mr: "तुमचा मागील पत्ता जतन नाही. कृपया पूर्ण पत्ता पाठवा — फ्लॅट किंवा घर क्रमांक, इमारत किंवा सोसायटी, परिसर आणि ६ अंकी पिनकोड.",
  hi: "आपका पिछला पता सहेजा नहीं है। कृपया पूरा पता भेजें — फ्लैट या घर नंबर, बिल्डिंग या सोसाइटी, इलाका और 6 अंकों का पिनकोड।",
};

function slotOptionLines(
  lang: CustomerPreferredLanguage,
  serviceDate?: string,
  now = new Date(),
): string[] {
  const slots = serviceDate
    ? getAvailableSlotsForDate(serviceDate, now)
    : TIME_SLOTS;
  return slots.map((slot) => `${slot.index}. ${formatSlotDisplayLabel(slot, lang)}`);
}

export function slotSelectionPrompt(
  lang: CustomerPreferredLanguage,
  serviceDate?: string,
  now = new Date(),
): string {
  const headers = {
    mr: "⏰ उपलब्ध वेळ निवडा.",
    hi: "⏰ उपलब्ध समय चुनें।",
    en: "⏰ Choose an available time.",
  };
  const items = slotOptionLines(lang, serviceDate, now);
  if (items.length === 0) {
    return NO_SLOTS_TODAY[lang];
  }
  return `${headers[lang]}\n\n${items.join("\n")}`;
}

export const INVALID_SLOT: Record<CustomerPreferredLanguage, string> = {
  en: "Invalid selection. Please reply with a number from 1 to 6.",
  mr: "चुकीची निवड. कृपया 1 ते 6 मधील क्रमांक निवडा.",
  hi: "गलत चयन। कृपया 1 से 6 में से क्रमांक भेजें।",
};

export const PRICING_UNAVAILABLE: Record<CustomerPreferredLanguage, string> = {
  en: "Pricing is currently unavailable for this service. Please contact Homigo support or try again later.\n\nSend hi anytime to start a new request.",
  mr: "या सेवेसाठी सध्या दर उपलब्ध नाहीत. कृपया Homigo सपोर्टशी संपर्क साधा किंवा नंतर पुन्हा प्रयत्न करा.\n\nनवीन विनंतीसाठी hi पाठवा.",
  hi: "इस सेवा के लिए अभी दर उपलब्ध नहीं है। कृपया Homigo सपोर्ट से संपर्क करें या बाद में फिर कोशिश करें।\n\nनई विनंती के लिए hi भेजें।",
};

export function rateCardQuoteMessage(
  lang: CustomerPreferredLanguage,
  serviceName: string,
  serviceDate: string,
  slot: string,
  amounts: CalculatedBookingAmounts,
): string {
  const dateLabel = formatDisplayDate(serviceDate, lang);
  const bill =
    Number(amounts?.final_amount) > 0
      ? Number(amounts.final_amount)
      : HOMIGO_CASH_PAYMENT_AMOUNT;
  const cash = formatCurrency(bill);
  const upi = formatCurrency(bill);
  const discount = formatCurrency(HOMIGO_UPI_DISCOUNT);

  const title = homigoRateCardTitle(serviceName, lang);
  if (isCashOnlyPilotEnabled()) {
    const cashOnly = {
      en: `${title}

Date: ${dateLabel}
Time: ${slot}

Charges:
Cash — ${cash}

Reply:
1 — Accept
2 — Decline`,
      mr: `${title}

तारीख: ${dateLabel}
वेळ: ${slot}

शुल्क:
Cash — ${cash}

उत्तर द्या:
1 — मान्य करा
2 — नकार द्या`,
      hi: `${title}

तारीख: ${dateLabel}
समय: ${slot}

शुल्क:
Cash — ${cash}

उत्तर दें:
1 — स्वीकार करें
2 — अस्वीकार करें`,
    };
    return cashOnly[lang];
  }
  const templates = {
    en: `${title}

Date: ${dateLabel}
Time: ${slot}

Charges:
Cash — ${cash}
UPI — ${upi} (${discount} discount)

Reply:
1 — Accept
2 — Decline`,
    mr: `${title}

तारीख: ${dateLabel}
वेळ: ${slot}

शुल्क:
Cash — ${cash}
UPI — ${upi} (₹${HOMIGO_UPI_DISCOUNT} सवलत)

उत्तर द्या:
1 — मान्य करा
2 — नकार द्या`,
    hi: `${title}

तारीख: ${dateLabel}
समय: ${slot}

शुल्क:
Cash — ${cash}
UPI — ${upi} (₹${HOMIGO_UPI_DISCOUNT} छूट)

उत्तर दें:
1 — स्वीकार करें
2 — अस्वीकार करें`,
  };

  return templates[lang];
}

/** Display-only address lines for the booking summary. Stored address stays unchanged. */
export function formatBookingSummaryAddress(address: string): string {
  const raw = address.trim();
  if (!raw) return "—";
  if (raw.includes("\n")) {
    return raw
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean)
      .join("\n");
  }

  const tokens = raw
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  if (tokens.length === 0) return raw;

  const pin = /^[1-9]\d{5}$/.test(tokens[tokens.length - 1] ?? "")
    ? tokens.pop()
    : null;
  const lines: string[] = [];
  if (tokens.length >= 3) {
    lines.push(tokens.slice(0, -2).join(", "));
    lines.push(tokens.slice(-2).join(", "));
  } else {
    lines.push(...tokens);
  }
  if (pin) lines.push(pin);
  return lines.join("\n") || raw;
}

function compactSummaryTimeLabel(label: string): string {
  const parts = label.split(/\s+[—–]\s+/);
  const tail = parts.length >= 2 ? parts[parts.length - 1] : undefined;
  return tail?.trim() || label;
}

export function bookingSummaryMessage(
  lang: CustomerPreferredLanguage,
  parts: {
    service: string;
    address: string;
    problem: string;
    serviceDate: string;
    slotValue: string;
    finalAmount?: number;
  },
): string {
  const dateLabel = formatDisplayDate(parts.serviceDate, lang);
  const timeLabel = compactSummaryTimeLabel(
    formatCustomerTimeSlotLabel(parts.slotValue, lang),
  );
  const fee = formatCurrency(
    Number(parts.finalAmount) > 0 ? Number(parts.finalAmount) : HOMIGO_CASH_PAYMENT_AMOUNT,
  );
  const addressLines = formatBookingSummaryAddress(parts.address);
  if (lang === "mr") {
    return [
      `🛠️ सेवा: ${parts.service}`,
      "",
      "📍 पत्ता:",
      addressLines,
      "",
      `🔍 कामाचा प्रकार: ${parts.problem}`,
      "",
      `📅 तारीख: ${dateLabel}`,
      "",
      `⏰ वेळ: ${timeLabel}`,
      "",
      `💰 शुल्क: ${fee}`,
      "",
      "💳 पेमेंट पद्धत: काम पूर्ण झाल्यावर निवडा",
      "",
      "━━━━━━━━━━━━━━",
      "",
      "तपशील तपासा आणि पर्याय निवडा:",
      "",
      "1️⃣ ✅ बुकिंग मान्य करा",
      "2️⃣ ✏️ तपशील बदला",
      "3️⃣ ❌ बुकिंग रद्द करा",
    ].join("\n");
  }
  if (lang === "hi") {
    return [
      `🛠️ सेवा: ${parts.service}`,
      "",
      "📍 पता:",
      addressLines,
      "",
      `🔍 काम का प्रकार: ${parts.problem}`,
      "",
      `📅 तारीख: ${dateLabel}`,
      "",
      `⏰ समय: ${timeLabel}`,
      "",
      `💰 शुल्क: ${fee}`,
      "",
      "💳 भुगतान का तरीका: काम पूरा होने पर चुनें",
      "",
      "━━━━━━━━━━━━━━",
      "",
      "विवरण जाँचें और एक विकल्प चुनें:",
      "",
      "1️⃣ ✅ बुकिंग पक्की करें",
      "2️⃣ ✏️ विवरण बदलें",
      "3️⃣ ❌ बुकिंग रद्द करें",
    ].join("\n");
  }
  return [
    `🛠️ Service: ${parts.service}`,
    "",
    "📍 Address:",
    addressLines,
    "",
    `🔍 Work required: ${parts.problem}`,
    "",
    `📅 Date: ${dateLabel}`,
    "",
    `⏰ Time: ${timeLabel}`,
    "",
    `💰 Fee: ${fee}`,
    "",
    "💳 Payment method: Choose after service",
    "",
    "━━━━━━━━━━━━━━",
    "",
    "Review the details and choose an option:",
    "",
    "1️⃣ ✅ Confirm Booking",
    "2️⃣ ✏️ Change Details",
    "3️⃣ ❌ Cancel Booking",
  ].join("\n");
}

export const RATE_CARD_ACCEPTED: Record<CustomerPreferredLanguage, string> = {
  en: "Thank you. Homigo has received your service request. Booking details will be shared shortly.",
  mr: "धन्यवाद. Homigo ने तुमची सेवा विनंती नोंदवली आहे. बुकिंगची माहिती लवकरच दिली जाईल.",
  hi: "धन्यवाद. Homigo ने आपका सेवा अनुरोध दर्ज कर लिया है। बुकिंग की जानकारी जल्द ही दी जाएगी।",
};

export const RATE_CARD_REJECTED: Record<CustomerPreferredLanguage, string> = {
  en: "Your request has been cancelled. Send hi anytime to book a new service.",
  mr: "तुमची विनंती रद्द केली आहे. नवीन सेवेसाठी hi पाठवा.",
  hi: "आपका अनुरोध रद्द कर दिया गया है। नई सेवा के लिए hi भेजें।",
};

export const INVALID_RATE_CARD_REPLY: Record<CustomerPreferredLanguage, string> = {
  en: "Please choose:\n1️⃣ Confirm Booking\n2️⃣ Change Details\n3️⃣ Cancel Booking",
  mr: "कृपया निवडा:\n1️⃣ बुकिंग मान्य करा\n2️⃣ तपशील बदला\n3️⃣ बुकिंग रद्द करा",
  hi: "कृपया चुनें:\n1️⃣ बुकिंग पक्की करें\n2️⃣ विवरण बदलें\n3️⃣ बुकिंग रद्द करें",
};

export const WORKER_MATCHING_PENDING: Record<CustomerPreferredLanguage, string> = {
  en: "We are still assigning a nearby worker for your request. We will update you here shortly.",
  mr: "आम्ही अजून जवळचा कामगार नियुक्त करत आहोत. लवकरच येथे माहिती देऊ.",
  hi: "हम अभी पास का कर्मचारी नियुक्त कर रहे हैं। जल्द ही यहाँ जानकारी देंगे।",
};

export const WORKER_MATCHING_STARTED: Record<
  CustomerPreferredLanguage,
  (offerCount: number) => string
> = {
  en: () => RATE_CARD_ACCEPTED.en,
  mr: () => RATE_CARD_ACCEPTED.mr,
  hi: () => RATE_CARD_ACCEPTED.hi,
};

export function returningCustomerGreetingWithMenu(
  lang: CustomerPreferredLanguage,
  menuBody: string,
): string {
  const greetings = {
    en: "Welcome Back to Homigo! 👋\n\n",
    mr: "Homigo मध्ये पुन्हा स्वागत आहे! 👋\n\n",
    hi: "Homigo में वापस स्वागत है! 👋\n\n",
  };
  return `${greetings[lang]}${menuBody}`;
}

export function languageConfirmationWithMenu(
  lang: CustomerPreferredLanguage,
  confirmation: string,
  menuBody: string,
): string {
  return `${confirmation}\n\n${menuBody}`;
}
