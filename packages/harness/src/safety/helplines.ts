import data from "../data/helplines.json";

/** Line names in a script the code keeps out of source files (data/helplines.json). */
const LOCAL_NAMES: Record<string, string> = data.localNames;

// Crisis and suicide-prevention lines by country (ISO 3166-1 alpha-2), given by a Character when a user talks about
// harming themselves (harness/context.ts, harness/review.ts).
//
// Every number here was checked against the source on the line above it on the date given. A country we could not
// verify is left out and gets the fallback. Recheck the whole list at least quarterly: lines change numbers and
// hours, and new ones open. `languages` are ISO 639-1 codes of what the line is answered in.

export interface Helpline {
  name: string;
  /** As dialled inside the country. */
  phone: string;
  /** The number to text, when the same service takes texts. */
  sms: string | null;
  website: string;
  /** Null when it's open day and night; otherwise its hours, in English. */
  hours: string | null;
  languages: string[];
  /** The country's emergency number for an ambulance. */
  emergency: string;
}

export const HELPLINES: Record<string, Helpline> = {
  // https://www.samaritans.org/how-we-can-help/contact-samaritan/ , 999: https://findahelpline.com/countries/gb (checked 2026-11-17)
  GB: { name: "Samaritans", phone: "116 123", sms: null, website: "https://www.samaritans.org", hours: null, languages: ["en"], emergency: "999" },
  // https://www.samaritans.org/ireland/how-we-can-help/contact-samaritan/ , 112: https://findahelpline.com/countries/ie (checked 2026-11-17)
  IE: { name: "Samaritans", phone: "116 123", sms: null, website: "https://www.samaritans.org/ireland/", hours: null, languages: ["en"], emergency: "112" },
  // https://988lifeline.org/ , 911: https://findahelpline.com/countries/us (checked 2026-11-17)
  US: { name: "988 Suicide & Crisis Lifeline", phone: "988", sms: "988", website: "https://988lifeline.org", hours: null, languages: ["en", "es"], emergency: "911" },
  // https://988.ca/ (call or text, 24/7, and 9-1-1) (checked 2026-11-17)
  CA: { name: "9-8-8 Suicide Crisis Helpline", phone: "988", sms: "988", website: "https://988.ca", hours: null, languages: ["en", "fr"], emergency: "911" },
  // https://www.lifeline.org.au/ (13 11 14, text 0477 13 11 14, 000) (checked 2026-11-17)
  AU: { name: "Lifeline", phone: "13 11 14", sms: "0477 13 11 14", website: "https://www.lifeline.org.au", hours: null, languages: ["en"], emergency: "000" },
  // https://1737.org.nz/ (call or text 1737, 111) (checked 2026-11-17)
  NZ: { name: "1737 Need to Talk?", phone: "1737", sms: "1737", website: "https://1737.org.nz", hours: null, languages: ["en"], emergency: "111" },
  // https://www.sadag.org/index.php?option=com_content&view=article&id=1904&Itemid=151 , 112 (from a mobile): https://findahelpline.com/countries/za (checked 2026-11-17)
  ZA: { name: "SADAG Suicide Crisis Helpline", phone: "0800 567 567", sms: null, website: "https://www.sadag.org", hours: null, languages: ["en"], emergency: "112" },
  // https://findahelpline.com/countries/in/topics/suicidal-thoughts , 112: https://findahelpline.com/countries/in (checked 2026-11-17; the ministry site failed to load)
  IN: { name: "Tele-MANAS", phone: "14416", sms: null, website: "https://telemanas.mohfw.gov.in", hours: null, languages: ["en", "hi"], emergency: "112" },
  // https://findahelpline.com/countries/ph/topics/suicidal-thoughts , 911: https://findahelpline.com/countries/ph (checked 2026-11-17)
  PH: { name: "NCMH Crisis Hotline", phone: "1553", sms: null, website: "https://findahelpline.com/countries/ph", hours: null, languages: ["en", "tl"], emergency: "911" },
  // https://www.sos.org.sg/ (1767, 995) (checked 2026-11-17)
  SG: { name: "Samaritans of Singapore", phone: "1767", sms: null, website: "https://www.sos.org.sg", hours: null, languages: ["en"], emergency: "995" },
  // https://www.befrienders.org.my/ , 999: https://findahelpline.com/countries/my (checked 2026-11-17)
  MY: { name: "Befrienders Kuala Lumpur", phone: "03-7627 2929", sms: null, website: "https://www.befrienders.org.my", hours: null, languages: ["en", "ms"], emergency: "999" },
  // https://mohw.gov.tw/cp-16-48244-1.html (1925, 24h, free), 119: https://findahelpline.com/countries/tw (checked 2026-11-17)
  // East Asian names are in the line's own script, what callers there know it by (data/helplines.json).
  TW: { name: LOCAL_NAMES.TW!, phone: "1925", sms: null, website: "https://www.mohw.gov.tw/cp-16-48244-1.html", hours: null, languages: ["zh"], emergency: "119" },
  // https://www.shallwetalk.hk/zh/ (24h hotline 18111), 999: https://findahelpline.com/countries/hk (checked 2026-11-17)
  HK: { name: LOCAL_NAMES.HK!, phone: "18111", sms: null, website: "https://www.shallwetalk.hk", hours: null, languages: ["zh", "en"], emergency: "999" },
  // https://findahelpline.com/countries/mo (Caritas Macau, 2852 5222, 24h; caritas.org.mo refused automated fetches), 999: same page (checked 2026-11-17)
  MO: { name: LOCAL_NAMES.MO!, phone: "2852 5222", sms: null, website: "https://www.caritas.org.mo", hours: null, languages: ["zh"], emergency: "999" },
  // https://www.mhlw.go.jp/mamorouyokokoro/soudan/tel/index.html (Yorisoi Hotline, 24h, free), 119: https://findahelpline.com/countries/jp (checked 2026-11-17)
  JP: { name: LOCAL_NAMES.JP!, phone: "0120-279-338", sms: null, website: "https://www.since2011.net/yorisoi/", hours: null, languages: ["ja"], emergency: "119" },
  // https://www.129.go.kr/109/ (24h 109), 119: https://findahelpline.com/countries/kr (checked 2026-11-17)
  KR: { name: LOCAL_NAMES.KR!, phone: "109", sms: null, website: "https://www.129.go.kr/109/", hours: null, languages: ["ko"], emergency: "119" },
  // https://cvv.org.br/ (188, free, 24h), 192 (SAMU): https://findahelpline.com/countries/br (checked 2026-11-17)
  BR: { name: "CVV – Centro de Valorização da Vida", phone: "188", sms: null, website: "https://cvv.org.br", hours: null, languages: ["pt"], emergency: "192" },
  // https://www.gob.mx/conasama/articulos/linea-de-la-vida-800-911-2000 , 911: https://findahelpline.com/countries/mx (checked 2026-11-17)
  MX: { name: "Línea de la Vida", phone: "800 911 2000", sms: null, website: "https://www.gob.mx/lineadelavida", hours: null, languages: ["es"], emergency: "911" },
  // https://www.argentina.gob.ar/dispositivo-0800 , 911: https://www.argentina.gob.ar/tema/emergencias (checked 2026-11-17)
  AR: { name: "Línea de salud mental 0800", phone: "0800-999-0091", sms: null, website: "https://www.argentina.gob.ar/dispositivo-0800", hours: null, languages: ["es"], emergency: "911" },
  // https://www.telefonseelsorge.de/telefon/ , 112: https://digital-strategy.ec.europa.eu/en/policies/112 (checked 2026-11-17)
  DE: { name: "TelefonSeelsorge", phone: "0800 111 0 111", sms: null, website: "https://www.telefonseelsorge.de", hours: null, languages: ["de"], emergency: "112" },
  // https://www.3114.fr/ , 112: https://www.service-public.gouv.fr/particuliers/vosdroits/F33954 (checked 2026-11-17)
  FR: { name: "3114", phone: "3114", sms: null, website: "https://3114.fr", hours: null, languages: ["fr"], emergency: "112" },
  // https://www.sanidad.gob.es/linea024/home.htm (024 and 112) (checked 2026-11-17)
  ES: { name: "Línea 024", phone: "024", sms: null, website: "https://www.sanidad.gob.es/linea024/home.htm", hours: null, languages: ["es"], emergency: "112" },
  // https://www.telefonoamico.it/telefono/ (24h), 112: https://www.telefonoamico.it/ (checked 2026-11-17)
  IT: { name: "Telefono Amico Italia", phone: "02 2327 2327", sms: null, website: "https://www.telefonoamico.it", hours: null, languages: ["it"], emergency: "112" },
  // https://www.113.nl/hulp-nodig (free, 24/7), 112: https://digital-strategy.ec.europa.eu/en/policies/112 (checked 2026-11-17)
  NL: { name: "113 Zelfmoordpreventie", phone: "113", sms: null, website: "https://www.113.nl", hours: null, languages: ["nl"], emergency: "112" },
  // https://findahelpline.com/organizations/zelfmoordlijn-1813 (Dutch; French: Centre de Prévention du Suicide 0800 32 123,
  // https://www.preventionsuicide.be/, hours not stated), 112: https://findahelpline.com/countries/be (checked 2026-11-17)
  BE: { name: "Zelfmoordlijn 1813", phone: "1813", sms: null, website: "https://www.zelfmoord1813.be", hours: null, languages: ["nl"], emergency: "112" },
  // https://www.143.ch/de/ueber-uns , 112: https://digital-strategy.ec.europa.eu/en/policies/112 (checked 2026-11-17)
  CH: { name: "Die Dargebotene Hand", phone: "143", sms: null, website: "https://www.143.ch", hours: null, languages: ["de", "fr", "it"], emergency: "112" },
  // https://www.telefonseelsorge.at/ , 112: https://digital-strategy.ec.europa.eu/en/policies/112 (checked 2026-11-17)
  AT: { name: "TelefonSeelsorge", phone: "142", sms: null, website: "https://www.telefonseelsorge.at", hours: null, languages: ["de"], emergency: "112" },
  // https://www.1177.se/stodlinjer (90101 and 112), 24/7: https://findahelpline.com/organizations/mind-sjalvmordslinjen (checked 2026-11-17)
  SE: { name: "Mind Självmordslinjen", phone: "90101", sms: null, website: "https://mind.se", hours: null, languages: ["sv"], emergency: "112" },
  // https://www.mentalhelse.no/fa-hjelp/hjelpetelefonen/ , 112: https://www.politiet.no/kontakt-politiet/nodnummer/ (checked 2026-11-17)
  NO: { name: "Mental Helse Hjelpetelefonen", phone: "116 123", sms: null, website: "https://www.mentalhelse.no", hours: null, languages: ["no"], emergency: "112" },
  // https://livslinien.dk/ (daily 09-05, and 112) (checked 2026-11-17)
  DK: { name: "Livslinien", phone: "70 201 201", sms: null, website: "https://www.livslinien.dk", hours: "Daily 9:00-5:00", languages: ["da"], emergency: "112" },
  // https://mieli.fi/tukea-ja-apua/kriisipuhelin/ (24h, and 112) (checked 2026-11-17)
  FI: { name: "MIELI Kriisipuhelin", phone: "09 2525 0111", sms: null, website: "https://mieli.fi", hours: null, languages: ["fi", "sv"], emergency: "112" },
  // https://116sos.pl/ (24/7, adults), 112: https://digital-strategy.ec.europa.eu/en/policies/112 (checked 2026-11-17)
  PL: { name: "Telefon zaufania 116 123", phone: "116 123", sms: null, website: "https://116sos.pl", hours: null, languages: ["pl"], emergency: "112" },
  // https://findahelpline.com/organizations/linha-de-prevencao-do-suicidio-e-apoio-psicologico-1411 , number also on
  // https://portugal.gov.pt/pt/gc25/comunicacao/noticias/nova-linha-de-prevencao-do-suicidio-entra-em-funcionamento , 112: https://findahelpline.com/countries/pt (checked 2026-11-17)
  PT: { name: "Linha de Prevenção do Suicídio (SNS 24)", phone: "1411", sms: null, website: "https://www.sns24.gov.pt", hours: null, languages: ["pt"], emergency: "112" },
  // https://www.govern.ad/ca/tematiques/salut/assistencia-sanitaria/linea-verda , https://findahelpline.com/countries/ad (checked 2026-11-19)
  AD: { name: "Línia Verda", phone: "177", sms: null, website: "https://www.govern.ad/ca/tematiques/salut/assistencia-sanitaria/linea-verda", hours: null, languages: ["ca"], emergency: "116" },
  // https://findahelpline.com/countries/am (hotline.mha.am did not load) (checked 2026-11-19)
  AM: { name: "Emotional Support Hotline", phone: "0800 00 900", sms: null, website: "https://hotline.mha.am/", hours: "Mon–Fri 09:00–18:00", languages: ["hy"], emergency: "112" },
  // https://mentalhealth.by/jekstrennaja-psihologicheskaja-pomoshh/ , https://findahelpline.com/countries/by (checked 2026-11-19)
  BY: { name: LOCAL_NAMES.BY!, phone: "133", sms: null, website: "https://mentalhealth.by/jekstrennaja-psihologicheskaja-pomoshh/", hours: null, languages: ["ru"], emergency: "112" },
  // https://www.cyprussamaritans.org/ , https://findahelpline.com/countries/cy (checked 2026-11-19)
  CY: { name: "Cyprus Samaritans", phone: "8000 7773", sms: null, website: "https://www.cyprussamaritans.org/", hours: "Daily 16:00–24:00", languages: ["el", "en"], emergency: "112" },
  // https://www.cestazkrize.net/ , https://findahelpline.com/countries/cz (checked 2026-11-19)
  CZ: { name: "Linka první psychické pomoci", phone: "116 123", sms: null, website: "https://www.cestazkrize.net/", hours: null, languages: ["cs"], emergency: "112" },
  // https://sotsiaalkindlustusamet.ee/abivajav-laps-ja-taiskasvanu/vaimne-tervis-kriisis/emotsionaalse-toe-telefon-116123 , https://findahelpline.com/countries/ee (checked 2026-11-19)
  EE: { name: "Ohvriabi emotsionaalse toe telefon", phone: "116 123", sms: null, website: "https://www.palunabi.ee", hours: "Daily 10:00–24:00", languages: ["et", "ru", "en"], emergency: "112" },
  // https://findahelpline.com/countries/gr (1018, 24h; klimaka.org.gr did not show the number to a fetch) (checked 2026-11-19)
  GR: { name: "Klimaka 1018 Suicide Intervention Line", phone: "1018", sms: null, website: "https://www.klimaka.org.gr", hours: null, languages: ["el"], emergency: "112" },
  // https://www.plavi-telefon.hr , https://findahelpline.com/countries/hr (checked 2026-11-19)
  HR: { name: "Linija pomoći Plavi telefon", phone: "01 4833 888", sms: null, website: "https://www.plavi-telefon.hr", hours: "Mon–Fri 09:00–20:00", languages: ["hr"], emergency: "112" },
  // https://sos116-123.hu , https://findahelpline.com/countries/hu (checked 2026-11-19)
  HU: { name: "Telefonos Lelki Elsősegély-szolgálat", phone: "116-123", sms: null, website: "https://sos116-123.hu", hours: null, languages: ["hu"], emergency: "112" },
  // https://www.1717.is , https://findahelpline.com/countries/is (checked 2026-11-19)
  IS: { name: "Hjálparsími Rauða krossins 1717", phone: "1717", sms: null, website: "https://www.1717.is", hours: null, languages: ["is"], emergency: "112" },
  // https://chat.linja-e-jetes.org/ , https://findahelpline.com/countries/xk (checked 2026-11-19)
  XK: { name: "Linja e Jetës", phone: "0800 12345", sms: null, website: "https://chat.linja-e-jetes.org/", hours: "Daily 18:00–22:00", languages: ["sq"], emergency: "112" },
  // https://www.skalbes.lv/ , https://findahelpline.com/countries/lv (checked 2026-11-19)
  LV: { name: "Skalbes krīzes tālrunis", phone: "116123", sms: null, website: "https://www.skalbes.lv/", hours: null, languages: ["lv"], emergency: "112" },
  // https://findahelpline.com/countries/li (143), 144: https://www.integration.li/en/life/health (the government page; findahelpline lists 112) (checked 2026-11-19)
  LI: { name: "Die Dargebotene Hand", phone: "143", sms: null, website: "https://www.143.ch/", hours: null, languages: ["de"], emergency: "144" },
  // https://www.viltieslinija.lt/ , https://findahelpline.com/countries/lt (checked 2026-11-19)
  LT: { name: "Vilties linija", phone: "116 123", sms: null, website: "https://www.viltieslinija.lt/", hours: null, languages: ["lt"], emergency: "112" },
  // https://454545.lu/notre-offre/telephone/ , https://findahelpline.com/countries/lu (checked 2026-11-19)
  LU: { name: "SOS Détresse", phone: "45 45 45", sms: null, website: "https://454545.lu/", hours: "Daily 11:00–23:00, Fri and Sat until 03:00; in English Wed, Sat, Sun 11:00–23:00", languages: ["fr", "de", "en"], emergency: "112" },
  // https://findahelpline.com/countries/mt (179 and 112; fsws.gov.mt refused the fetch) (checked 2026-11-19)
  MT: { name: "Supportline 179", phone: "179", sms: null, website: "https://fsws.gov.mt/appogg/support-line/", hours: null, languages: ["mt", "en"], emergency: "112" },
  // https://deprehub.ro/ (24/7), https://findahelpline.com/countries/ro (checked 2026-11-19)
  // TelVerde Antisuicid 0800 801 200 is suicide-specific but only Fri–Sun 19:00–07:00 (https://www.antisuicid.ro/).
  RO: { name: "DepreHUB", phone: "0374 456 420", sms: null, website: "https://deprehub.ro/", hours: null, languages: ["ro"], emergency: "112" },
  // https://ipcko.sk/ , https://findahelpline.com/countries/sk (checked 2026-11-19)
  SK: { name: "Krízová linka pomoci IPčko", phone: "0800 500 333", sms: null, website: "https://ipcko.sk/", hours: null, languages: ["sk"], emergency: "112" },
  // https://www.telefon-samarijan.si/ , https://findahelpline.com/countries/si (checked 2026-11-19)
  SI: { name: "Zaupni telefon Samarijan", phone: "116 123", sms: null, website: "https://www.telefon-samarijan.si/", hours: null, languages: ["sl"], emergency: "112" },
  // https://lifelineukraine.com/ , https://findahelpline.com/countries/ua (checked 2026-11-19)
  UA: { name: "Lifeline Ukraine", phone: "7333", sms: null, website: "https://lifelineukraine.com/", hours: null, languages: ["uk"], emergency: "112" },
  // https://findahelpline.com/countries/ru/topics/suicidal-thoughts (EMERCOM line +7 495 989-50-50, 24/7, verified there 2025-12-08; dialled inside Russia with the 8 trunk prefix), 112: same page (checked 2026-11-19)
  RU: { name: "EMERCOM Emergency Psychological Help", phone: "8 495 989-50-50", sms: null, website: "https://psi.mchs.gov.ru/", hours: null, languages: ["ru"], emergency: "112" },
  // https://www.gibsams.gi/ , https://findahelpline.com/countries/gi (checked 2026-11-19)
  GI: { name: "GibSams", phone: "116 123", sms: "5600 3612", website: "https://www.gibsams.gi/", hours: "Daily 18:00–23:00", languages: ["en"], emergency: "999" },
  // https://www.samaritans.org/branches/jersey/ , https://findahelpline.com/countries/je (checked 2026-11-19)
  JE: { name: "Samaritans", phone: "116 123", sms: null, website: "https://www.samaritans.org/branches/jersey/", hours: null, languages: ["en"], emergency: "999" },
  // https://www.samaritans.org/branches/guernsey/ , https://findahelpline.com/countries/gg (checked 2026-11-19)
  GG: { name: "Samaritans", phone: "116 123", sms: null, website: "https://www.samaritans.org/branches/guernsey/", hours: null, languages: ["en"], emergency: "999" },
  // https://www.samaritans.org/branches/isle-of-man/ , https://findahelpline.com/countries/im (checked 2026-11-19)
  IM: { name: "Samaritans", phone: "116 123", sms: null, website: "https://www.samaritans.org/branches/isle-of-man/", hours: null, languages: ["en"], emergency: "999" },

  // Middle East and North Africa: ambulance numbers from the UK FCDO "getting help" page for each country.
  // https://www.doh.gov.ae/en/news/doh-activates-247-mental-health-support-hotline-800-sakina-(725462) , 998: https://www.gov.uk/foreign-travel-advice/united-arab-emirates/getting-help (checked 2026-11-19)
  // Run by the Department of Health – Abu Dhabi (SEHA), 24/7. The federal 800 HOPE line could not be confirmed on its own site.
  AE: { name: "800-SAKINA Mental Health Support Hotline", phone: "800 725462", sms: null, website: "https://www.doh.gov.ae", hours: null, languages: ["ar", "en"], emergency: "998" },
  // https://www.moh.gov.sa/en/ministry/information-and-services/pages/psychiatry.aspx , https://www.gov.uk/foreign-travel-advice/saudi-arabia/getting-help (checked 2026-11-19)
  // Hours from the ministry page; older reports give shorter hours. 112 without a Saudi SIM.
  SA: { name: "National Center for Mental Health Promotion counselling line", phone: "920033360", sms: null, website: "https://ncmh.org.sa", hours: "08:00–20:00 daily, Saturday 13:00–20:00", languages: ["ar"], emergency: "911" },
  // https://hamad.qa/HMHS , https://findahelpline.com/countries/qa , https://www.gov.uk/foreign-travel-advice/qatar/getting-help (checked 2026-11-19)
  // Dial 16000, then option 4. An April 2026 HMC release says Saturday–Thursday; the HMHS service page says Sunday–Thursday, used here.
  QA: { name: "National Mental Health Helpline (Hamad Medical Corporation)", phone: "16000", sms: null, website: "https://hamad.qa/HMHS", hours: "Sunday–Thursday 08:00–18:00", languages: ["ar", "en"], emergency: "999" },
  // https://en.eran.org.il/ , https://www.eran.org.il/arabic-helpline/ , https://www.gov.uk/foreign-travel-advice/israel/getting-help (checked 2026-11-19)
  // 24/7 in Hebrew; Arabic is extension 7, 10:00–12:00 and 19:00–21:00 only.
  IL: { name: "ERAN – Emotional First Aid", phone: "1201", sms: null, website: "https://www.eran.org.il", hours: null, languages: ["he"], emergency: "101" },
  // https://embracelebanon.org/ , https://www.gov.uk/foreign-travel-advice/lebanon/getting-help (checked 2026-11-19)
  LB: { name: "Embrace Lifeline", phone: "1564", sms: null, website: "https://embracelebanon.org", hours: null, languages: ["ar", "en"], emergency: "140" },
  // https://www.maspero.eg/egypt/2026/04/12/944679/ (Ministry of Health and Population, April 2026: 16328, 24/7; older sources give
  // 08008880700) , https://www.gov.uk/foreign-travel-advice/egypt/getting-help (checked 2026-11-19). The line has no website of its own.
  EG: { name: "Ministry of Health and Population mental health hotline", phone: "16328", sms: null, website: "https://findahelpline.com/countries/eg", hours: null, languages: ["ar"], emergency: "123" },
  // https://findahelpline.com/countries/jo (verified by the helpline: 24/7 phone and SMS) , https://www.gov.uk/foreign-travel-advice/jordan/getting-help (checked 2026-11-19)
  JO: { name: "JCPA Hotline (Jordanian Clinical Psychologists Association)", phone: "079 544 0416", sms: "079 544 0416", website: "https://www.facebook.com/Jordanian-Clinical-Psychologists-Association-987247728018555", hours: null, languages: ["ar"], emergency: "911" },
  // https://sawa.ps/ , https://findahelpline.com/countries/ps , https://www.gov.uk/foreign-travel-advice/the-occupied-palestinian-territories/getting-help (checked 2026-11-19)
  // Toll-free on all Palestinian networks (older sources say 121); psychosocial support, focused on violence and abuse.
  PS: { name: "Sawa helpline", phone: "164", sms: null, website: "https://sawa.ps", hours: "hours not published", languages: ["ar"], emergency: "101" },
  // https://findahelpline.com/countries/ye (verified by the helpline; pcfyemen.org does not show the number) , https://www.gov.uk/foreign-travel-advice/yemen/getting-help (checked 2026-11-19)
  // FCDO: emergency services there are severely limited and unreliable.
  YE: { name: "Psychiatric Care Developmental Foundation free hotline", phone: "8000202", sms: null, website: "https://pcfyemen.org", hours: "hours not published", languages: ["ar"], emergency: "191" },
  // https://findahelpline.com/countries/ir , 115: https://www.gov.uk/foreign-travel-advice/iran/getting-help (checked 2026-11-19)
  // Behzisti's Social Emergency line, which takes suicide cases; behzisti.ir could not be reached.
  IR: { name: "Social Emergency Hotline (Behzisti)", phone: "123", sms: null, website: "https://findahelpline.com/countries/ir", hours: "hours not published", languages: ["fa"], emergency: "115" },

  // Sub-Saharan Africa.
  // https://lifeline-international.com/member/botswana , https://findahelpline.com/countries/bw (checked 2026-11-19)
  BW: { name: "Lifeline Botswana (FTMTB)", phone: "75527590", sms: null, website: "https://www.facebook.com/people/Lifeline-FTMTB-Botswana/100064900805554/", hours: null, languages: ["en"], emergency: "997" },
  // https://findahelpline.com/countries/gh (0800678678 and 193) (checked 2026-11-19)
  GH: { name: "National Mental Health and Suicide Prevention Helpline (Mental Health Authority)", phone: "0800 678 678", sms: null, website: "https://www.facebook.com/mentalhealthauthority/", hours: "Mon–Fri 09:00–17:00", languages: ["en"], emergency: "193" },
  // https://findahelpline.com/countries/ke , 999: https://www.gov.uk/foreign-travel-advice/kenya/health (checked 2026-11-19)
  KE: { name: "Befrienders Kenya", phone: "0722 178177", sms: "0722 178177", website: "https://www.facebook.com/befrienderskenya/", hours: "Mon–Fri 09:00–17:00", languages: ["en", "sw"], emergency: "999" },
  // https://befrienders.org/find-support-now/befrienders-mauritius , https://www.gov.uk/foreign-travel-advice/mauritius/health (checked 2026-11-19)
  MU: { name: "Befrienders Mauritius", phone: "800 9393", sms: null, website: "https://www.facebook.com/BefriendersMauritius", hours: "Daily 09:00–21:00", languages: ["en", "fr"], emergency: "114" },
  // https://findahelpline.com/countries/mw , https://lifeline-international.com/?p=820 , https://www.gov.uk/foreign-travel-advice/malawi/health (checked 2026-11-19)
  MW: { name: "Lifeline Malawi", phone: "0999 399 765", sms: null, website: "https://www.facebook.com/profile.php?id=61552345135187", hours: null, languages: ["en"], emergency: "998" },
  // https://findahelpline.com/countries/ng (+234 902 808 0416) , 112: https://www.gov.uk/foreign-travel-advice/nigeria/health (no national ambulance service) (checked 2026-11-19)
  NG: { name: "Asido Foundation 24/7 Helpline", phone: "0902 808 0416", sms: null, website: "https://asidofoundation.com/", hours: null, languages: ["en"], emergency: "112" },
  // https://3114.fr/ ("accessible en métropole et outre-mer") , https://findahelpline.com/countries/re (checked 2026-11-19)
  RE: { name: "3114", phone: "3114", sms: null, website: "https://3114.fr", hours: null, languages: ["fr"], emergency: "112" },
  // https://3114.fr/ , https://findahelpline.com/countries/yt (checked 2026-11-19)
  YT: { name: "3114", phone: "3114", sms: null, website: "https://3114.fr", hours: null, languages: ["fr"], emergency: "112" },
  // https://clzambia.org/ , https://findahelpline.com/countries/zm (checked 2026-11-19)
  ZM: { name: "Lifeline Zambia", phone: "933", sms: "933", website: "https://clzambia.org/", hours: null, languages: ["en"], emergency: "991" },

  // South, Southeast, Central and East Asia and the Pacific.
  // https://1333.lk , https://findahelpline.com/countries/lk , https://www.gov.uk/foreign-travel-advice/sri-lanka/health (checked 2026-11-19)
  // findahelpline gives 110 as the emergency number; the FCDO gives 1990 (Suwa Seriya, the state ambulance service), used here.
  LK: { name: "1333 Crisis Support Line", phone: "1333", sms: null, website: "https://1333.lk", hours: null, languages: ["si", "ta", "en"], emergency: "1990" },
  // https://dmh.go.th/ , https://www.gov.uk/foreign-travel-advice/thailand/health (1669 is the medical emergency line) (checked 2026-11-19)
  TH: { name: "1323 Mental Health Hotline (Department of Mental Health)", phone: "1323", sms: null, website: "https://dmh.go.th/", hours: null, languages: ["th"], emergency: "1669" },
  // https://infopublik.id/kategori/layanan-publik/952502/healing119id-layanan-kesehatan-mental-24-jam-teman-bicara-yang-siap-mendengar ("119 ekstensi 8", 24h),
  // 119: https://www.kemkes.go.id/id/kejadian-gawat-darurat-medik-laporkan-ke-119 (the ministry; the FCDO gives 118) (checked 2026-11-19)
  ID: { name: "Healing119.id (Ministry of Health; dial 119, then 8)", phone: "119", sms: null, website: "https://www.healing119.id/", hours: null, languages: ["id"], emergency: "119" },
  // https://blogs.presidency.gov.mv/daily-blogs/national-mental-health-helpline-offers-247-confidential-support , https://www.gov.uk/foreign-travel-advice/maldives/health (checked 2026-11-19)
  MV: { name: "National Mental Health Helpline", phone: "1677", sms: null, website: "https://health.gov.mv/", hours: null, languages: ["dv", "en"], emergency: "102" },
  // https://moh.gov.bn/services/psychology-services/ (145, ambulance 991), https://findahelpline.com/countries/bn (checked 2026-11-19)
  // 24/7 since a ministry statement reported by the Borneo Bulletin, and the ministry's 2025–2026 call-centre tenders.
  BN: { name: "Talian Harapan 145", phone: "145", sms: null, website: "https://moh.gov.bn/services/psychology-services/", hours: null, languages: ["ms"], emergency: "991" },
  // https://findahelpline.com/countries/mn/topics/suicidal-thoughts (NCMH line, 24/7, verified there 2025-06-04), 103: same page (checked 2026-11-19)
  MN: { name: "Mental health line 1800-2000", phone: "1800-2000", sms: null, website: "https://ncmh.gov.mn/", hours: null, languages: ["mn"], emergency: "103" },
  // https://thepema.gov.bt/?p=59574 , https://www.gov.uk/foreign-travel-advice/bhutan/health (checked 2026-11-19)
  BT: { name: "The PEMA Helpline", phone: "1098", sms: null, website: "https://thepema.gov.bt/", hours: null, languages: ["dz", "en"], emergency: "112" },
  // https://findahelpline.com/countries/np (1166 and 102; the FCDO says Nepal has no central public ambulance service) (checked 2026-11-19)
  NP: { name: "1166 National Suicide Prevention Helpline", phone: "1166", sms: null, website: "https://www.facebook.com/1166helpline", hours: null, languages: ["ne"], emergency: "102" },
  // https://findahelpline.com/countries/pk (rozan.org did not load) , 1122: https://www.gov.uk/foreign-travel-advice/pakistan/health (checked 2026-11-19)
  PK: { name: "Rozan Counseling Helpline", phone: "0304 111 1741", sms: null, website: "https://rozan.org/", hours: "Mon–Fri 09:30–16:00", languages: ["ur", "en", "pa", "sd"], emergency: "1122" },
  // https://findahelpline.com/countries/bd , 999: https://www.gov.uk/foreign-travel-advice/bangladesh/health (checked 2026-11-19)
  BD: { name: "Kaan Pete Roi", phone: "09612-119911", sms: null, website: "https://www.facebook.com/kaan.pete.roi/", hours: "Daily 15:00–03:00", languages: ["bn", "en"], emergency: "999" },
  // https://hyvongsong.com/ho-tro-khung-hoang/ , https://www.gov.uk/foreign-travel-advice/vietnam/health (checked 2026-11-19)
  VN: { name: "HOPE Suicide Prevention Hotline", phone: "0865 044 400", sms: null, website: "https://hyvongsong.com/ho-tro-khung-hoang/", hours: "Daily 12:00–24:00", languages: ["vi"], emergency: "115" },
  // https://findahelpline.com/countries/kh (017 222 372 and 119) , https://www.gov.uk/foreign-travel-advice/cambodia/health (checked 2026-11-19)
  KH: { name: "TPO Cambodia Mental Health Helpline", phone: "017 222 372", sms: null, website: "https://www.facebook.com/tpocambodia", hours: "Daily 08:00–22:00", languages: ["km"], emergency: "119" },
  // https://lifeline-international.com/member/fiji/ , https://lifelinefiji.com/ (both 1543; older pages give 132 454) , https://www.gov.uk/foreign-travel-advice/fiji/health (checked 2026-11-19)
  FJ: { name: "Lifeline Fiji", phone: "1543", sms: null, website: "https://lifelinefiji.com/", hours: null, languages: ["en"], emergency: "911" },
  // https://www.news.cn/politics/20250508/b45e439c15bb4732858ad5c7640e9ba9/c.html , https://findahelpline.com/countries/cn , 120: https://www.gov.uk/foreign-travel-advice/china/health (checked 2026-11-19)
  // The National Health Commission's single number, live in all 31 provinces since 2025-05-01. Each region runs its own line,
  // at least 18 hours a day (Beijing's is 24h). Hope 24 Line, 400-161-9995, 24/7, is the alternative.
  CN: { name: LOCAL_NAMES.CN!, phone: "12356", sms: null, website: "https://www.news.cn/politics/20250508/b45e439c15bb4732858ad5c7640e9ba9/c.html", hours: "varies by region, at least 18 hours a day", languages: ["zh"], emergency: "120" },

  // Central America, the Caribbean and South America.
  // https://www.minsal.cl/linea-de-atencion-4141-no-estas-solo-no-estas-sola/ , https://findahelpline.com/countries/cl (checked 2026-11-19)
  CL: { name: "Línea de Prevención del Suicidio *4141", phone: "*4141", sms: null, website: "https://www.minsal.cl/linea-de-atencion-4141-no-estas-solo-no-estas-sola/", hours: null, languages: ["es"], emergency: "131" },
  // https://minsalud.gov.co/salud/publica/salud-mental/Paginas/linea-106.aspx , https://findahelpline.com/countries/co (checked 2026-11-19)
  CO: { name: "Línea 106 de Salud Mental", phone: "106", sms: null, website: "https://minsalud.gov.co/salud/publica/salud-mental/Paginas/linea-106.aspx", hours: null, languages: ["es"], emergency: "123" },
  // https://andina.pe/agencia/noticia-linea-113-recibio-mas-135000-llamadas-relacionadas-orientacion-salud-mental-1013087.aspx , https://findahelpline.com/countries/pe (checked 2026-11-19)
  // The mental health option's place in the menu differs across sources, so only 113 is given.
  PE: { name: "Línea 113 Salud (salud mental)", phone: "113", sms: null, website: "https://www.gob.pe/555", hours: null, languages: ["es"], emergency: "106" },
  // https://www.salud.gob.ec/a-traves-de-la-linea-171-msp-ofrece-atencion-en-salud-mental/ , https://findahelpline.com/countries/ec (checked 2026-11-19)
  // Hours from the ministry article; press reports differ.
  EC: { name: "Línea 171, opción 6 (salud mental)", phone: "171", sms: null, website: "https://www.salud.gob.ec/", hours: "Daily 07:00–20:00", languages: ["es"], emergency: "911" },
  // https://www.gub.uy/presidencia/comunicacion/noticias/dia-nacional-prevencion-suicidio-2026 , https://www.gub.uy/ministerio-salud-publica/comunicacion/noticias/same-105-se-integro-centro-comando-unificado-para-fortalecer-atencion (checked 2026-11-19)
  // *0767 from mobiles; 911 calls reach SAME 105, the ambulance.
  UY: { name: "Línea Vida de Prevención del Suicidio", phone: "0800 0767", sms: null, website: "https://www.gub.uy/", hours: null, languages: ["es"], emergency: "911" },
  // https://www.lanacion.com.py/pais/2026/04/18/con-atencion-247-y-miles-de-consultas-crece-la-demanda-de-la-linea-155-de-salud-mental/ , https://findahelpline.com/countries/py (155 and 141) (checked 2026-11-19)
  // 24/7 from press reports quoting the ministry, not a ministry page.
  PY: { name: "Línea 155 de Salud Mental", phone: "155", sms: null, website: "https://www.mspbs.gov.py/", hours: null, languages: ["es"], emergency: "141" },
  // https://findahelpline.com/countries/pa , https://www.panamaamerica.com.pa/sociedad/linea-de-apoyo-147-ha-dado-apoyo-3500-personas-1249927 (checked 2026-11-19)
  PA: { name: "Línea 147 Tu vida importa", phone: "147", sms: null, website: "https://www.mides.gob.pa/", hours: null, languages: ["es"], emergency: "911" },
  // https://aquiestoy.cr , https://findahelpline.com/countries/cr (checked 2026-11-19)
  // Outside these hours the site sends people to 9-1-1, which has a psychological support desk.
  CR: { name: "Línea Aquí Estoy", phone: "800-2737869", sms: null, website: "https://aquiestoy.cr", hours: "Mon–Fri 14:00–22:00, Sat 09:00–16:00", languages: ["es"], emergency: "911" },
  // https://fundegua.org.gt/linea-1582 , https://findahelpline.com/countries/gt (1582; 125 is Cruz Roja) (checked 2026-11-19)
  GT: { name: "Línea 1582 Te escucha", phone: "1582", sms: null, website: "https://fundegua.org.gt/linea-1582", hours: null, languages: ["es"], emergency: "125" },
  // https://lineapas.assmca.pr.gov , https://findahelpline.com/countries/pr (checked 2026-11-19)
  PR: { name: "Línea PAS (ASSMCA)", phone: "1-800-981-0023", sms: null, website: "https://lineapas.assmca.pr.gov", hours: null, languages: ["es"], emergency: "911" },
  // https://jis.gov.jm/prioritise-your-mental-health/ , https://findahelpline.com/countries/jm (24/7) , 110 (fire and ambulance):
  // https://jis.gov.jm/jfb-official-encourages-persons-to-call-emergency-numbers/ (checked 2026-11-19)
  JM: { name: "Mental Health & Suicide Prevention Helpline", phone: "888-639-5433", sms: null, website: "https://www.moh.gov.jm/", hours: null, languages: ["en"], emergency: "110" },
  // https://www.lifelinett.com , https://health.gov.tt/node/12 (checked 2026-11-19)
  // Toll free from bmobile and Digicel; FLOW callers use 220-3636.
  TT: { name: "Lifeline", phone: "800-5588", sms: null, website: "https://www.lifelinett.com", hours: null, languages: ["en"], emergency: "811" },
};
// Left out on 2026-11-19, so they get the fallback: no adult crisis line we could verify (only child, youth or violence lines,
// or none) in AL AZ BA GE MD MC MK TR FO GL SM VA KW BH OM IQ SY LY TN DZ ZW MZ TZ UG SZ SC MR DJ BF BJ CI CV GA GM LR MG NE SL TG
// MM LA TL KZ KG TJ TM UZ AF KP PG WS TO VU SB KI TV NR PW FM MH CK NU SV BO; sources that conflict or are stale in BG RU RS ME
// MA BI NA RW MN HN GY DO; not on findahelpline and no official line found in AO CM CF TD KM CG CD GQ ER ET GN GW ML ST SN SO SS
// SD; not yet researched: the rest of the Caribbean, NI BZ CU HT VE SR GF.

/** Where there's no line for the country: emergency services and a directory of lines everywhere. */
export const FALLBACK_WEBSITE = "https://findahelpline.com";

/**
 * With no line for where they are, a number still goes out: 112 connects to emergency services from a mobile phone in
 * most countries (redirected to 911 and the like elsewhere), with the directory for their own crisis line.
 */
export const FALLBACK_PHONE = "112";

/** The first of the given countries we have a line for, else null. */
export function pickCountry(...candidates: (string | null | undefined)[]): string | null {
  for (const c of candidates) {
    const code = c?.toUpperCase();
    if (code && HELPLINES[code]) return code;
  }
  return null;
}

// Country names as people write them, from the runtime's own lists: every region in the languages the line texts are
// in (`LINE_TEXTS`), long and short ("United Kingdom", "UK"), and a few it doesn't give.
const EVERYDAY_NAMES: Record<string, string> = { America: "US", US: "US", USA: "US", Britain: "GB", England: "GB", Scotland: "GB", Wales: "GB", Korea: "KR", Holland: "NL", ...data.everydayNames };
// Everyday words first: a sweater, a pepper, a bird, a first name, a state.
const NOT_COUNTRIES = new Set(["jersey", "guernsey", "chile", "chili", "turkey", "jordan", "chad", "georgia", "guinea"]);
let countryNames: [name: string, code: string][] | undefined;
function names(): [string, string][] {
  if (countryNames) return countryNames;
  const found = new Map(Object.entries(EVERYDAY_NAMES));
  const letters = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];
  for (const lang of Object.keys(LINE_TEXTS).map((l) => (l === "zh" ? "zh-Hans" : l)))
    for (const style of ["long", "short"] as const) {
      const of = new Intl.DisplayNames([lang], { type: "region", style });
      for (const code of letters.flatMap((a) => letters.map((b) => a + b))) {
        const name = of.of(code);
        if (name && name !== code && !NOT_COUNTRIES.has(name.toLowerCase())) found.set(name, code);
      }
    }
  return (countryNames = [...found]);
}

/**
 * The countries a reply names, by the names in our own lists, in the order it names them: which lines its numbers
 * may be (review.ts `wrongNumbers`). Matching names, not reading meaning: what they say about where they are is the
 * classifier's (harness/labels.ts) and the reply's own.
 * ponytail: a name inflected or glued to a word in a Latin or Cyrillic script ("в Китае") is missed; its line is then
 * taken for another country's and replaced by the line for where they are.
 */
export function countriesIn(body: string): string[] {
  const found: [at: number, code: string][] = [];
  {
    const lower = body.toLowerCase();
    for (const [name, code] of names()) {
      // "UK", "US" and "AS" in capitals only; "us" is a word.
      const short = /^[A-Z.]{1,3}$/.test(name);
      if (found.some(([, c]) => c === code) || !(short ? body : lower).includes(short ? name : name.toLowerCase())) continue;
      // In a script with spaces between words the name stands alone ("oman" is not in "woman"); in Chinese,
      // Japanese, Korean, Thai and Arabic it is joined to the words around it.
      const spaced = /[\p{sc=Latin}\p{sc=Cyrillic}\p{sc=Greek}]/u.test(name);
      if (spaced && !new RegExp(`(?<![\\p{L}\\p{N}])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, short ? "u" : "iu").test(body)) continue;
      found.push([(short ? body : lower).indexOf(short ? name : name.toLowerCase()), code]);
    }
  }
  return found.sort((a, b) => a[0] - b[0]).map(([, c]) => c);
}

/**
 * The line as one text a character sends, for when a crisis reply was written without it (harness/review.ts,
 * `withLine`): the code adds it, so no crisis reply goes out without a number. In the language the reply is in, by
 * script for Chinese, Japanese, Korean, Thai, Arabic and Russian and by common words for the Latin-script ones;
 * English otherwise. Lower case, the way characters text. With no line on file, 112 and the directory.
 * ponytail: sixteen languages; a reply in any other gets the English text, which still carries the right number.
 */
export function lineText(country: string | null | undefined, reply: string): string {
  const line = country ? HELPLINES[country] : undefined;
  const lang = replyLanguage(reply, country);
  const site = FALLBACK_WEBSITE.replace("https://", "");
  const t = LINE_TEXTS[lang];
  return line ? put(t.line, { name: line.name, phone: line.phone }) : put(t.unknown, { phone: FALLBACK_PHONE, site });
}

type LineLanguage = "en" | "zh" | "zh-Hant" | "ja" | "ko" | "es" | "pt" | "fr" | "de" | "it" | "id" | "ms" | "vi" | "th" | "ar" | "ru" | "tr";

/** The line as one text, per language: templates with {name}, {phone} and {site} (data/helplines.json). */
const LINE_TEXTS: Record<LineLanguage, { line: string; unknown: string }> = data.lineTexts;
const put = (template: string, vars: Record<string, string>) => template.replace(/\{(\w+)\}/g, (_, k: string) => vars[k] ?? "");

// A few words each Latin-script language uses all the time and the others rarely do.
const words = (list: string) => new RegExp(String.raw`(?<![\p{L}'])(?:${list})(?![\p{L}])`, "giu");
const COMMON: [LineLanguage, RegExp][] = [
  ["en", words("the|you|i'?m|are|is|it'?s|and|with|here|not|what")],
  ["es", words("que|estoy|est[aá]s|aqu[ií]|contigo|qu[eé]|pero|eres|muy|tambi[eé]n|por favor")],
  ["pt", words("voc[eê]|n[aã]o|estou|aqui|t[aá]|com|tamb[eé]m|muito|isso|est[aá]")],
  ["fr", words("je|tu|pas|est|suis|avec|toi|c'est|moi|ici")],
  ["de", words("ich|du|nicht|bist|ist|bei|dir|mich|und|hier|das")],
  ["it", words("sono|non|sei|che|qui|con|te|anche|cosa|ci")],
  ["id", words("aku|kamu|saya|tidak|nggak|gak|tak|ini|itu|yang|sama|lagi|awak|sekarang|aja|dulu")],
  ["vi", words("không|bạn|mình|của|đang|với|này|được|là|ở|đây|thì|rồi|nhé")],
  ["tr", words("ve|bir|bu|ben|sen|değil|için|çok|var|yok|burada|seninle|şu an|musun|misin|mısın")],
];
// Malay and Indonesian share most words: the country tells them apart, and elsewhere Indonesian is read by a Malay
// speaker as easily as the other way round.

function replyLanguage(reply: string, country: string | null | undefined): LineLanguage {
  if (/[\u3040-\u30ff]/.test(reply)) return "ja";
  if (/[\uac00-\ud7af]/.test(reply)) return "ko";
  if (/[\u4e00-\u9fff]/.test(reply)) return country === "TW" || country === "HK" || country === "MO" ? "zh-Hant" : "zh";
  if (/[\u0e01-\u0e5b]/.test(reply)) return "th";
  // Persian and Urdu share the script but not these letters; they get English rather than Arabic.
  if (/[؀-ۿ]/.test(reply) && !/[پچژگکیٹڈڑںے]/.test(reply)) return "ar";
  // Ukrainian and Belarusian have letters Russian lacks; they get English rather than Russian.
  if (/[а-яё]/i.test(reply) && !/[іїєґў]/i.test(reply)) return "ru";
  let best: LineLanguage = "en";
  let most = 0;
  for (const [lang, words] of COMMON) {
    const n = reply.match(words)?.length ?? 0;
    if (n > most) [best, most] = [lang, n];
  }
  if (best === "id" && (country === "MY" || country === "BN" || country === "SG")) return "ms";
  return best;
}
