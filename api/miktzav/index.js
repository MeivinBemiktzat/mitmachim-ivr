/**
 * מערכת IVR - פורום "מקצב" (miktzav.com)
 * ================================
 * מערכת טלפונית מלאה לגלישה בפורום miktzav.com (מבוסס NodeBB, אותה תשתית
 * פורום בדיוק כמו mitmachim.top/f2.freeivr.co.il/otzaria.org/good-link.org/
 * bina.top/weather-forum.co.il) דרך מערכת "ימות המשיח", מבוססת על ספריית
 * yemot-router2 (מודול API הרשמי).
 *
 * קובץ זה הוא עותק מותאם (מבחינת דומיין, מזהה מערכת ותחילית נתיב ה-API
 * בלבד) של api/binatop/index.js (גרסת פורום בינה טופ) - ר' תיעוד מפורט
 * יותר שם; כל הלוגיקה, זרימות הניווט וההערות הטכניות זהות במהותן, למעט
 * ההבדלים המצוינים כאן.
 *
 * ארכיטקטורה: קובץ יחיד (index.js) + package.json משותף לכל הפרויקט.
 * מיועד לפריסה כ-Serverless Function ב-Vercel, כפונקציה נפרדת תחת
 * api/miktzav/index.js (בדיוק כמו api/yemot, api/freeivr, api/otzaria,
 * api/goodlink, api/binatop, api/eklimos) - כדי שיהיה אפשר להצביע אליו
 * מהגדרות שלוחה שונה בממשק הניהול של ימות המשיח, ללא שום התנגשות בין
 * המערכות (לא ב-session, לא בקבצי הקלטה, ולא בשלוחות).
 * דומיין הפרויקט (משותף): https://mitmachim-ivr.vercel.app
 * הכתובת הספציפית לשלוחה זו: https://mitmachim-ivr.vercel.app/api/miktzav
 *
 * הערה חשובה על תחילית נתיב ה-API: שלא כמו שאר הפורומים הנתמכים (שכולם
 * חושפים את ה-REST API של NodeBB תחת /api/... באותיות קטנות), פורום מקצב
 * חושף אותו תחת /API/... באותיות גדולות (כך סופק ע"י המשתמש, לדוגמה
 * https://miktzav.com/API/recent) - לכן כל קריאות הנתונים כאן (config/
 * recent/notifications/search/categories/category/topic וכו') משתמשות
 * בקבוע API_PREFIX ('/API') במקום המחרוזת הקשיחה '/api' ששאר הגרסאות
 * משתמשות בה. נתיב ה-login (/login, ללא קידומת) אינו מושפע ונשאר זהה.
 * אם בעתיד יתברר שחלק מהנתיבים בפועל רגישים לרישיות אחרת, יש לעדכן את
 * API_PREFIX או נתיב ספציפי בהתאם.
 *
 * מבנה הקובץ (מודולרי פנימית, למרות שהוא קובץ אחד):
 *   1. תשתית: קבועים, HTTP client לפורום (ללא cache - כל קריאה מביאה מידע עדכני)
 *   2. שכבת נתונים: פונקציות שמביאות מידע מ-NodeBB API (עם retry, בלי cache)
 *   3. שכבת הקראה: המרת תוכן פורום למבני message של ימות (טיפול בתאריכים, מחברים וכו')
 *   4. עזרי ניווט משותפים
 *   5. שכבת ניווט: תפריטים (ראשי, פוסטים אחרונים, נושאים אחרונים, קטגוריות
 *      ותתי-קטגוריות רקורסיבית, אשכול/הודעות, עזרה)
 *   6. הרכבת הראוטר וייצוא ל-Vercel
 *
 * תפריט ראשי נוכחי: 1=פוסטים אחרונים, 2=נושאים אחרונים, 3=קטגוריות,
 * 4=חיפוש קולי (הקלטה -> תמלול -> חיפוש בפורום, ר' voiceSearchFlow),
 * 5=התראות אישיות (זיהוי לפי מספר הטלפון המתקשר, ר' notificationsFlow
 * ו-api/userStore.js + api/register.js - הערך שנבחר שם הוא "miktzav"),
 * 6=עזרה, 9=הגדרות אישיות (כרגע: הרשמה/הסרה מצינתוקים על התראות חדשות -
 * ר' settingsFlow/tzintukSettingsFlow ו-api/tzintukSender.js +
 * api/cron/check-notifications.js).
 * שלוחות 0/8 (חזרה למיקום אחרון, מנהל) הוסרו במלואן מהקוד, כולל שמירת מיקום
 * ב-Vercel Blob וה-cache בזיכרון.
 *
 * הערה חשובה על אימות (session): לפי בקשת המשתמש, פורום מקצב משתמש באותו
 * שם משתמש/סיסמא כמו פורום מתמחים טופ/פורום ימות - ולכן מודול זה משתמש
 * *באותם* משתני סביבה בדיוק (SERVICE_USERNAME/SERVICE_PASSWORD) כמו
 * api/yemot/index.js, ואינו מגדיר משתני סביבה נפרדים משלו (בניגוד לדפוס
 * שננקט ב-api/freeivr, ששם יש FREEIVR_SERVICE_USERNAME/
 * FREEIVR_SERVICE_PASSWORD נפרדים - כאן זה מיותר כי מדובר באותו חשבון
 * בפועל, לפי בקשת המשתמש).
 * משתני הסביבה הקשורים להתראות/לאתר ההרשמה (UPSTASH/CRON/QSTASH) משותפים
 * לכל הפורומים ואינם דורשים הוספה כלשהי - וכך גם משתני הסביבה.
 *
 * הערה: מוזיקת רקע (music_on_hold) אינה מנוהלת בקוד זה בכלל -
 * היא מוגדרת ומופעלת ברמת השלוחה בממשק ניהול ימות המשיח בלבד.
 */

'use strict';

const express = require('express');
const { YemotRouter, ExitError } = require('yemot-router2');
const axios = require('axios');
// שלוחה 5 (התראות אישיות): שליפת שיוך מספר-טלפון -> פרטי התחברות בפורום,
// שנשמר מראש דרך אתר ההרשמה (api/register.js). ר' תיעוד מפורט ב-userStore.js
// ובפונקציה notificationsFlow למטה.
const {
  getUserCredentials,
  saveUserCredentials,
  subscribeToTzintuk,
  unsubscribeFromTzintuk,
  getTzintukSubscription,
  markTzintukListJoined,
  setTzintukListId
} = require('../../lib/userStore');
// חיבור פועל בפועל של מנגנון רשימות הצינתוק החינמיות (ר' תיעוד מפורט
// ב-api/tzintukListManager.js) - עד לתיקון הזה המודול הזה היה קיים בפרויקט
// אך לא נקרא משום מקום, ולכן tzintukListId/listJoined לא נוצרו/התעדכנו
// אף פעם, וה-cron (check-notifications.js) דילג על כל מנוי לצינתוק בלי
// לשלוח אף התראה בפועל, אף פעם.
const { getOrCreateTzintukListId, checkListJoined, resetTzintukList } = require('../../lib/tzintukListManager');
// שלוחה 9->2: הזנת שם משתמש/סיסמא מהטלפון (מקלדת רב-הקשה מובנית של ימות,
// typing_playback_mode='EnglishKeyboard' ב-call.read(mode='tap')).
// מקש 8 בתוך topicFlow: סיכום נושא בבינה מלאכותית (Gemini), לפי מפתח/מפתחות
// שהמשתמש הזין מראש באתר ההרשמה (ר' aiSummaryFlow למטה).
const { getAiKeys, saveAiKeys } = require('../../lib/aiKeyStore');
const { summarizeTopic } = require('../../lib/geminiSummarizer');
const { createChatFlow } = require('../../lib/chatFlow');

/* ============================================================
 * 1. תשתית כללית
 * ============================================================ */

// זהות המערכת (system) לשימוש מול userStore.js - מבדילה בין רשומות פורום
// מקצב לבין רשומות שאר הפורומים הנתמכים באותו מספר טלפון (ר' תיעוד
// מפורט ב-userStore.js / getUserCredentials).
const FORUM_SYSTEM_ID = 'miktzav';
// פורום מקצב בשורש הדומיין שלו (כמו mitmachim.top ו-good-link.org) -
// לכן FORUM_BASE הוא כתובת הדומיין בלבד, ללא תת-נתיב נוסף.
const FORUM_BASE = 'https://miktzav.com';
// תחילית נתיב ה-API של פורום מקצב - באותיות גדולות (לפי דוגמת המשתמש:
// https://miktzav.com/API/recent), שלא כמו שאר הפורומים הנתמכים (/api/
// באותיות קטנות). ר' הערה מפורטת בראש הקובץ.
const API_PREFIX = '/API';
// כתובת השרת עצמו: ב-Vercel, VERCEL_URL מכיל את הדומיין האמיתי של הפריסה
// הנוכחית (כולל פריסות preview, שיש להן דומיין ייחודי לכל פריסה) - אם לא
// נשתמש בו ונשתמש בכתובת ה-production הקבועה בלבד, קריאה עצמית לשירות
// התמלול (transcribeRecording) תיכשל בפריסות preview עם 404, כי הן רצות
// תחת דומיין אחר לגמרי. SERVER_BASE הקבוע משמש רק כברירת מחדל למקומי.
const SERVER_BASE = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'https://mitmachim-ivr.vercel.app';
// שרת הניהול של ימות המשיח - דרכו מורידים קבצי הקלטה שנשמרו ע"י type='record'
// (ר' תיעוד ליד downloadRecording/voiceSearchFlow). לא קשור לפורום miktzav.com.
const YEMOT_MANAGEMENT_BASE = 'https://www.call2all.co.il/ym/api';

// הגדרות HTTP client לפורום - keep-alive + timeout סביר + compression
const http = axios.create({
  baseURL: FORUM_BASE,
  timeout: 8000,
  headers: {
    'User-Agent': 'MitmachimIVR-Miktzav/1.0 (+https://mitmachim-ivr.vercel.app)',
    'Accept-Encoding': 'gzip, deflate, br'
  }
});

/**
 * עוטף כל קריאת רשת בניסיון חוזר יחיד לפני כישלון סופי (יציבות מול תקלות זמניות).
 * הערה: אין כאן שכבת cache - בכוונה. כל כניסה לשלוחה חייבת להביא את הנתונים
 * העדכניים ביותר מהפורום ברגע הכניסה, ללא צורך ברענון ידני וללא סיכון להצגת
 * מידע ישן (נושאים אחרונים, תוכן קטגוריה וכו').
 * @param {Function} fn - פונקציה אסינכרונית לביצוע
 * @param {number} retries - כמות ניסיונות נוספים
 */
async function withRetry(fn, retries = 1) {
  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (attempt < retries) {
        await new Promise((r) => setTimeout(r, 300 * (attempt + 1)));
      }
    }
  }
  throw lastErr;
}

/**
 * ניהול session של "משתמש שירות" קבוע בפורום, לצורך קריאה ל-API-ים שדורשים
 * חיבור (כגון /api/search - חיפוש חסום לאורחים ב-NodeBB כברירת מחדל, ראו הערה
 * ליד fetchNewestTopics). ה-session מוחזק בזיכרון התהלי�� (module-level state):
 *   1. GET /api/config -> csrf_token + עוגיית express.sid ראשונית.
 *   2. POST /login עם username/password/_csrf -> עוגיית session מחוברת.
 * העוגייה נשמרת ומצורפת ידנית לכל בקשה מוגנת (Cookie header), ומתבצע login
 * מחדש אוטומטי אם מתקבל 401 (session פג/לא תקין) - כדי שלא יידרש רענון ידני.
 * הרשאות: SERVICE_USERNAME + SERVICE_PASSWORD במשתני הסביבה (ראו .env.example).
 * אם לא הוגדרו, שלוחות שדורשות session (שלוחה 2) יחזירו הודעת שגיאה ברורה.
 */
let sessionCookie = null;
let sessionLoginPromise = null;

async function loginServiceAccount() {
  const username = process.env.SERVICE_USERNAME;
  const password = process.env.SERVICE_PASSWORD;
  if (!username || !password) {
    throw new Error('SERVICE_USERNAME/SERVICE_PASSWORD לא מוגדרים בסביבה - לא ניתן להתחבר לפורום');
  }

  const configRes = await http.get(`${API_PREFIX}/config`, {
    headers: sessionCookie ? { Cookie: sessionCookie } : {}
  });
  const csrfToken = configRes.data?.csrf_token;
  const initialCookie = extractCookie(configRes.headers['set-cookie']);
  if (!csrfToken) throw new Error('לא התקבל csrf_token מ-/api/config');

  const loginRes = await http.post('/login', { username, password }, {
    headers: {
      'x-csrf-token': csrfToken,
      Cookie: initialCookie || (sessionCookie || ''),
      'Content-Type': 'application/json'
    },
    validateStatus: (s) => s < 500
  });

  if (loginRes.status >= 400) {
    throw new Error(`התחברות משתמש שירות נכשלה (סטטוס ${loginRes.status})`);
  }

  const loginCookie = extractCookie(loginRes.headers['set-cookie']);
  sessionCookie = loginCookie || initialCookie;
  if (!sessionCookie) throw new Error('לא התקבלה עוגיית session אחרי התחברות');
  console.log('[AUTH] התחברות משתמש שירות הצליחה (miktzav)');
  return sessionCookie;
}

/** מבטיח שיש session תקף (מתחבר אם עוד אין), תוך מניעת התחברויות מקבילות כפולות. */
async function ensureSession() {
  if (sessionCookie) return sessionCookie;
  if (!sessionLoginPromise) {
    sessionLoginPromise = loginServiceAccount().finally(() => { sessionLoginPromise = null; });
  }
  return sessionLoginPromise;
}

/** שולף רק את זוג ה-key=value של express.sid (מתעלם מ-Path/HttpOnly/וכו') מתוך
 *  מערך כותרות set-cookie, כדי לשלוח Cookie header תקין בבקשות הבאות. */
function extractCookie(setCookieHeaders) {
  if (!setCookieHeaders) return null;
  const arr = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
  const parts = arr.map((c) => c.split(';')[0].trim()).filter(Boolean);
  return parts.length ? parts.join('; ') : null;
}

/**
 * מבצע קריאת GET מאומתת (עם session של משתמש השירות) אל נתיב מוגן בפורום.
 * מתחבר אוטומטית אם אין session עדיין, ומתחבר מחדש פעם אחת אם מתקבל 401
 * (למשל session שפג) - כדי שלא יידרש רענון ידני אף פעם.
 */
async function authenticatedGet(path, params) {
  await ensureSession();
  try {
    const res = await http.get(path, { params, headers: { Cookie: sessionCookie } });
    return res.data;
  } catch (err) {
    if (err.response?.status === 401) {
      console.log('[AUTH] session פג תוקף, מתחבר מחדש (miktzav)');
      sessionCookie = null;
      await ensureSession();
      const res = await http.get(path, { params, headers: { Cookie: sessionCookie } });
      return res.data;
    }
    throw err;
  }
}

/**
 * מתחבר לפורום כ-*משתמש קצה ספציפי* (לא משתמש השירות הקבוע) לצורך שלוחה 5
 * (התראות אישיות). זהו session נפרד לגמרי מ-sessionCookie/loginServiceAccount
 * למעלה: אסור בשום אופן לערבב בין השניים או לשמור את עוגיית המשתמש הקצה
 * ב-sessionCookie המשותף - זה ישבש את משתמש השירות עבור כל שיחה אחרת שרצה
 * באותו זמן על אותו תהליך Vercel.
 * מחזיר את ה-Cookie header (string) לשימוש בקריאות הבאות מול הפורום.
 */
async function loginAsUser(username, password) {
  const configRes = await http.get(`${API_PREFIX}/config`);
  const csrfToken = configRes.data?.csrf_token;
  const initialCookie = extractCookie(configRes.headers['set-cookie']);
  if (!csrfToken) throw new Error('לא התקבל csrf_token מ-/api/config');

  const loginRes = await http.post('/login', { username, password }, {
    headers: {
      'x-csrf-token': csrfToken,
      Cookie: initialCookie || '',
      'Content-Type': 'application/json'
    },
    validateStatus: (s) => s < 500
  });

  if (loginRes.status >= 400) {
    throw new Error(`התחברות המשתמש לפורום נכשלה (סטטוס ${loginRes.status}) - יתכן ששם המשתמש או הסיסמא שהוזנו בהרשמה שגויים`);
  }

  const loginCookie = extractCookie(loginRes.headers['set-cookie']);
  const userCookie = loginCookie || initialCookie;
  if (!userCookie) throw new Error('לא התקבלה עוגיית session אחרי התחברות המשתמש');
  return userCookie;
}

/** שולף את רשימת ההתראות (notifications) האישיות של המשתמש המחובר. */
async function fetchUserNotifications(userCookie) {
  return withRetry(async () => {
    const { data } = await http.get(`${API_PREFIX}/notifications`, { headers: { Cookie: userCookie } });
    return data;
  }, 1);
}

/** סופר את מספר ההתראות ש*עדיין לא נקראו* (read שאינו true) - המונה ה"אמיתי"
 *  שהמשתמש ביקש: התראות שלא נראו בשום מקום, לא בטלפון ולא במחשב/בפעמון באתר.
 *  NodeBB מסמן כל התראה בשדה read בוליאני; התראה שנקראה מגיעה עם read=true
 *  ולכן לא נספרת כאן. עד לתיקון נספרו כל ההתראות מאז ההרשמה (לפי timestamp),
 *  כולל כאלה שכבר נקראו - ומכאן התלונה "אומר כל הזמן שיש הרבה התראות". */
function countUnread(notifications) {
  return (notifications || []).filter((n) => n && !n.read).length;
}

/** מסמן רשימת התראות (לפי nid) כ"נקראו" בפורום - best-effort. כך שהתראה
 *  שהמשתמש *שמע בטלפון* נחשבת נקראה בדיוק כמו התראה שנקראה בפעמון באתר,
 *  ולא תיספר עוד. משתמש ב-Write API של NodeBB (PUT /api/v3/notifications/read)
 *  עם עוגיית המשתמש + csrf token מ-/api/config. כל שגיאה נלכדת ומתועדת בלבד. */
async function markNotificationsRead(userCookie, nids) {
  const list = (nids || []).filter((n) => n != null);
  if (list.length === 0) return;
  try {
    const configRes = await http.get(`${API_PREFIX}/config`, { headers: { Cookie: userCookie } });
    const csrfToken = configRes.data?.csrf_token;
    if (!csrfToken) return;
    await http.put(`${API_PREFIX}/v3/notifications/read`, { nids: list }, {
      headers: { Cookie: userCookie, 'x-csrf-token': csrfToken, 'Content-Type': 'application/json' },
      timeout: 8000,
      validateStatus: (s) => s < 500
    });
  } catch (err) {
    console.error('[markNotificationsRead] סימון התראות כנקראו נכשל (best-effort)', err.message);
  }
}

function parseNotificationTarget(notif) {
  if (!notif) return null;
  const path = String(notif.path || notif.bodyLong || '');
  const m = path.match(/\/topic\/(\d+)(?:\/([^/?#]+))?(?:\/(\d+))?/);
  if (m) {
    const tid = m[1];
    const slug = m[2] ? `${tid}/${m[2]}` : '';
    const postIndex = m[3] ? parseInt(m[3], 10) : null;
    return { tid, slug, postIndex };
  }
  if (notif.tid) return { tid: String(notif.tid), slug: '', postIndex: null };
  return null;
}

/* ============================================================
 * 2. שכבת נתונים - NodeBB REST API (miktzav.com)
 * NodeBB חושף כל דף כ-JSON על ידי הוספת api/ בתחילת הנתיב.
 * לדוגמה: miktzav.com/recent -> miktzav.com/API/recent (שימו לב לאותיות
 *   הגדולות ב-API, ר' הערה מפורטת בראש הקובץ והקבוע API_PREFIX)
 * ============================================================ */

/** פוסטים/נושאים אחרונים בפורום (ממוין לפי זמן פעילות אחרונה/תגובה אחרונה) -
 *  נשלף מחדש בכל קריאה, ללא cache. נתיב ציבורי - אינו דורש session. */
async function fetchRecentTopics(page = 1) {
  return withRetry(async () => {
    const { data } = await http.get(`${API_PREFIX}/recent`, { params: { page } });
    return data;
  }, 1);
}

/** נושאים (אשכולות) חדשים, ממוינים לפי זמן *יצירת האשכול* (topic.timestamp).
 *  הערה קריטית: /api/search ב-NodeBB חסום לאורחים - לכן נעשה שימוש
 *  ב-authenticatedGet (משתמש שירות). */
async function fetchNewestTopics(page = 1) {
  return withRetry(() => authenticatedGet(`${API_PREFIX}/search`, {
    in: 'titles',
    term: '',
    matchWords: 'all',
    by: '',
    categories: '',
    searchChildren: 'false',
    hasTags: '',
    replies: '',
    repliesFilter: 'atleast',
    timeFilter: 'newer',
    timeRange: '',
    sortBy: 'topic.timestamp',
    sortDirection: 'desc',
    showAs: 'topics',
    page
  }), 1);
}

/** ממיר תגובת /api/search לרשימת אובייקטי topic שטוחה. */
function parseNewestTopicsResponse(data) {
  const posts = data.posts || data.topics || [];
  return posts
    .map((p) => {
      if (p.title || p.titleRaw) return p;
      if (!p.topic) return null;
      return { ...p.topic, user: p.topic.user || p.user };
    })
    .filter(Boolean);
}

/** חיפוש חופשי בפורום לפי טקסט (term) - משמש בשלוחה 4 (חיפוש קולי). */
async function fetchSearchResults(term, page = 1) {
  return withRetry(() => authenticatedGet(`${API_PREFIX}/search`, {
    in: 'titlesposts',
    term,
    matchWords: 'all',
    by: '',
    categories: '',
    searchChildren: 'false',
    hasTags: '',
    replies: '',
    repliesFilter: 'atleast',
    timeFilter: '',
    timeRange: '',
    sortBy: '',
    sortDirection: 'desc',
    showAs: 'topics',
    page
  }), 1);
}

/** רשימת כל הקטגוריות בפורום, כולל תתי-קטגוריות. */
async function fetchCategories() {
  return withRetry(async () => {
    const { data } = await http.get(`${API_PREFIX}/categories`);
    return data;
  }, 1);
}

/** משטח עץ קטגוריות לרשימה שטוחה, לשימוש בתפריט הקולי. */
function flattenCategoryTree(categories, depth = 0) {
  const out = [];
  for (const cat of categories || []) {
    if (cat.disabled) continue;
    out.push({ ...cat, _depth: depth });
    if (Array.isArray(cat.children) && cat.children.length > 0) {
      out.push(...flattenCategoryTree(cat.children, depth + 1));
    }
  }
  return out;
}

/** נושאים (אשכולות) בתוך קטגוריה מסוימת. */
async function fetchCategoryTopics(cid, slug, page = 1) {
  return withRetry(async () => {
    const path = slug ? `${API_PREFIX}/category/${slug}` : `${API_PREFIX}/category/${cid}`;
    const { data } = await http.get(path, { params: { page } });
    return data;
  }, 1);
}

/** תוכן אשכול (topic) שלם, כולל כל ההודעות (posts). */
async function fetchTopic(tid, slug, page = 1) {
  return withRetry(async () => {
    const path = slug ? `${API_PREFIX}/topic/${slug}` : `${API_PREFIX}/topic/${tid}`;
    const { data } = await http.get(path, { params: { page } });
    return data;
  }, 1);
}


/* ============================================================
 * 2ג. שכבת נתונים - משתמשים (NodeBB Users API)
 * ============================================================ */

/** חיפוש משתמשים לפי מונח חיפוש (טקסט). משתמש ב-/api/users עם query. */
async function fetchUserSearch(query) {
  return withRetry(() => authenticatedGet('/api/users', {
    query,
    section: 'sort-posts',
    sortBy: 'postcount'
  }), 1);
}

/** שליפת רשימת משתמשים לפי קטגוריה: 'sort-reputation', 'online', 'sort-posts', 'sort-joindate'. */
async function fetchUserList(section, page = 1) {
  return withRetry(() => authenticatedGet('/api/users', { section, page }), 1);
}

/** שליפת פרופיל משתמש לפי userslug (למשל 'admin' או 'user123'). */
async function fetchUserProfile(userslug) {
  return withRetry(async () => {
    const { data } = await http.get(`/api/user/${encodeURIComponent(userslug)}`);
    return data;
  }, 1);
}

/** שליפת הפוסטים של משתמש לפי userslug. */
async function fetchUserPosts(userslug, page = 1) {
  return withRetry(async () => {
    const { data } = await http.get(`/api/user/${encodeURIComponent(userslug)}/posts`, { params: { page } });
    return data;
  }, 1);
}

/** שליפת הנושאים שפתח משתמש לפי userslug. */
async function fetchUserTopics(userslug, page = 1) {
  return withRetry(async () => {
    const { data } = await http.get(`/api/user/${encodeURIComponent(userslug)}/topics`, { params: { page } });
    return data;
  }, 1);
}

/** שליפת הקבוצות של משתמש לפי userslug. */
async function fetchUserGroups(userslug) {
  return withRetry(async () => {
    const { data } = await http.get(`/api/user/${encodeURIComponent(userslug)}/groups`);
    return data;
  }, 1);
}

/** שליפת העוקבים של משתמש לפי userslug. */
async function fetchUserFollowers(userslug) {
  return withRetry(async () => {
    const { data } = await http.get(`/api/user/${encodeURIComponent(userslug)}/followers`);
    return data;
  }, 1);
}

/** שליפת המשתמשים שאחריהם המשתמש עוקב, לפי userslug. */
async function fetchUserFollowing(userslug) {
  return withRetry(async () => {
    const { data } = await http.get(`/api/user/${encodeURIComponent(userslug)}/following`);
    return data;
  }, 1);
}

/* ============================================================
 * 2ב. תמלול קול - הורדת הקלטה ממערכת ימות ושליחתה לתמלול (Python)
 * ============================================================ */

const DOWNLOAD_RECORDING_RETRIES = 3;
const DOWNLOAD_RECORDING_RETRY_DELAY_MS = 400;

async function downloadRecording(recordingPath) {
  const token = process.env.YEMOT_MANAGEMENT_TOKEN;
  if (!token) {
    throw new Error('YEMOT_MANAGEMENT_TOKEN לא מוגדר בסביבה - לא ניתן להוריד הקלטות');
  }
  let lastErr;
  for (let attempt = 0; attempt <= DOWNLOAD_RECORDING_RETRIES; attempt++) {
    try {
      const { data } = await axios.get(`${YEMOT_MANAGEMENT_BASE}/DownloadFile`, {
        params: { token, path: recordingPath, _cb: Date.now() },
        responseType: 'arraybuffer',
        timeout: 15000,
        headers: { 'Cache-Control': 'no-cache', Pragma: 'no-cache' }
      });
      return Buffer.from(data);
    } catch (err) {
      lastErr = err;
      if (err.response?.status === 404 && attempt < DOWNLOAD_RECORDING_RETRIES) {
        await new Promise((r) => setTimeout(r, DOWNLOAD_RECORDING_RETRY_DELAY_MS * (attempt + 1)));
        continue;
      }
      break;
    }
  }
  if (lastErr?.response?.status === 404) {
    throw new Error(`קובץ ההקלטה לא נמצא בנתיב ${recordingPath} לאחר ${DOWNLOAD_RECORDING_RETRIES + 1} ניסיונות`);
  }
  throw lastErr;
}

async function transcribeRecording(wavBuffer) {
  const bypassSecret = process.env.VERCEL_PROTECTION_BYPASS_SECRET;
  const { data } = await axios.post(`${SERVER_BASE}/api/transcribe`, wavBuffer, {
    headers: {
      'Content-Type': 'audio/wav',
      ...(bypassSecret ? { 'x-vercel-protection-bypass': bypassSecret } : {})
    },
    timeout: 20000,
    maxBodyLength: 20 * 1024 * 1024
  });
  if (!data || typeof data.text !== 'string') {
    throw new Error('תגובת שירות התמלול לא תקינה');
  }
  return data.text.trim();
}

/* ============================================================
 * 3. שכבת הקראה - הפיכת תוכן טקסטואלי מהפורום למבני message של ימות
 * ============================================================ */

/** מסיר תגי HTML, קישורים גולמיים ותווים בעייתיים מטקסט המיועד להקראה. */
function sanitizeForSpeech(raw) {
  if (!raw) return '';
  let text = String(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/g, 'קישור')
    .replace(/@[\w.\-א-ת]+/g, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, 'ו')
    .replace(/[#*_`~^]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length > 1200) text = text.slice(0, 1200) + '... הטקסט המלא ארוך מכדי להיקרא במלואו';
  return text;
}

/** ניקוי טקסט הודעה לצורך *סיכום AI* (ולא הקראה ישירה): מסיר תגי HTML
 *  ורווחים מיותרים, אך שומר על הטקסט המלא (בלי החלפת קישורים ב"קישור"
 *  ובלי חיתוך ל-1200 תו כמו sanitizeForSpeech) - כי כאן הטקסט נשלח למודל
 *  שפה, לא למנוע ההקראה, וההגבלה הכוללת על אורך המקור נעשית במקום אחד
 *  מרוכז (MAX_SOURCE_CHARS ב-geminiSummarizer.js). */
function stripHtmlForSummary(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** בונה מערך messages להקראת כותרת פוסט/נושא כולל מטא-דאטה. */
function buildTopicHeaderMessages(topic) {
  const authorName = topic.user?.displayname || topic.user?.username || 'אנונימי';
  const date = new Date(topic.timestamp || topic.lastposttime || Date.now());
  const dateStr = `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
  const replies = topic.postcount != null ? topic.postcount - 1 : 0;

  const messages = [
    { type: 'text', data: sanitizeForSpeech(topic.title || topic.titleRaw || 'ללא כותרת'), removeInvalidChars: true }
  ];
  messages.push({ type: 'text', data: `מאת ${sanitizeForSpeech(authorName)}`, removeInvalidChars: true });
  messages.push({ type: 'date', data: dateStr });
  if (replies > 0) {
    messages.push({ type: 'text', data: `${replies} תגובות`, removeInvalidChars: true });
  }
  return messages;
}

/** מביא את ההודעה האחרונה האמיתית באשכול (topic), ישירות מ-API. */
async function fetchLastPost(tid, slug, postcount) {
  const firstPageData = await fetchTopic(tid, slug, 1);
  const realPageCount = firstPageData.pagination?.pageCount || 1;

  let posts = firstPageData.posts || [];
  if (realPageCount > 1) {
    const lastPageData = await fetchTopic(tid, slug, realPageCount);
    if (lastPageData.posts && lastPageData.posts.length > 0) {
      posts = lastPageData.posts;
    }
  }

  return posts.length > 0 ? posts[posts.length - 1] : null;
}

/** בונה מערך messages להקראת ה-teaser (ההודעה האחרונה האמיתית) של נושא. */
async function buildTeaserMessages(topic, index, total) {
  let lastPost = null;
  try {
    lastPost = await fetchLastPost(topic.tid, topic.slug || '', topic.postcount);
  } catch (err) {
    console.error('[buildTeaserMessages] שגיאה בשליפת ההודעה האחרונה', topic.tid, err.message);
  }

  const authorName = lastPost?.user?.displayname || lastPost?.user?.username || 'אנונימי';
  const date = new Date(lastPost?.timestamp || topic.lastposttime || Date.now());
  const dateStr = `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
  const content = sanitizeForSpeech(lastPost?.content);

  return [
    { type: 'text', data: `פוסט ${index + 1} מתוך ${total}`, removeInvalidChars: true },
    { type: 'text', data: `בנושא: ${sanitizeForSpeech(topic.title || 'ללא כותרת')}`, removeInvalidChars: true },
    { type: 'text', data: `מאת ${sanitizeForSpeech(authorName)}`, removeInvalidChars: true },
    { type: 'date', data: dateStr },
    { type: 'text', data: content || 'הודעה ללא תוכן טקסטואלי', removeInvalidChars: true }
  ];
}

function buildPostMessages(post, index, total) {
  const authorName = post.user?.displayname || post.user?.username || 'אנונימי';
  const date = new Date(post.timestamp || Date.now());
  const dateStr = `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
  const content = sanitizeForSpeech(post.content);

  return [
    { type: 'text', data: `הודעה ${index + 1} מתוך ${total}`, removeInvalidChars: true },
    { type: 'text', data: `מאת ${sanitizeForSpeech(authorName)}`, removeInvalidChars: true },
    { type: 'date', data: dateStr },
    { type: 'text', data: content || 'הודעה ללא תוכן טקסטואלי', removeInvalidChars: true }
  ];
}


/* ============================================================
 * 3ב. בניית הודעות פרופיל משתמש
 * ============================================================ */

/** בונה מערך messages להקראת פרטי פרופיל משתמש. מקריא רק שדות שקיימים בפועל. */
function buildUserProfileMessages(user) {
  const messages = [];
  const displayName = user.displayname || user.username || 'אנונימי';
  messages.push({ type: 'text', data: `פרופיל המשתמש: ${sanitizeForSpeech(displayName)}`, removeInvalidChars: true });

  if (user.username) {
    messages.push({ type: 'text', data: `שם משתמש: ${sanitizeForSpeech(user.username)}`, removeInvalidChars: true });
  }
  if (user.reputation != null) {
    messages.push({ type: 'text', data: `מוניטין: ${user.reputation}`, removeInvalidChars: true });
  }
  if (user.profileviews != null) {
    messages.push({ type: 'text', data: `צפיות בפרופיל: ${user.profileviews}`, removeInvalidChars: true });
  }
  if (user.lastonline) {
    const lastOnline = new Date(user.lastonline);
    const lastOnlineStr = `${String(lastOnline.getDate()).padStart(2, '0')}/${String(lastOnline.getMonth() + 1).padStart(2, '0')}/${lastOnline.getFullYear()}`;
    messages.push({ type: 'text', data: `התחברות אחרונה:`, removeInvalidChars: true });
    messages.push({ type: 'date', data: lastOnlineStr });
  }
  if (user.joindate) {
    const joinDate = new Date(user.joindate);
    const joinDateStr = `${String(joinDate.getDate()).padStart(2, '0')}/${String(joinDate.getMonth() + 1).padStart(2, '0')}/${joinDate.getFullYear()}`;
    messages.push({ type: 'text', data: `תאריך הצטרפות:`, removeInvalidChars: true });
    messages.push({ type: 'date', data: joinDateStr });
  }
  if (user.email) {
    messages.push({ type: 'text', data: `כתובת מייל: ${sanitizeForSpeech(user.email)}`, removeInvalidChars: true });
  }
  if (user.location) {
    messages.push({ type: 'text', data: `מיקום: ${sanitizeForSpeech(user.location)}`, removeInvalidChars: true });
  }
  if (user.age && user.age > 0) {
    messages.push({ type: 'text', data: `גיל: ${user.age}`, removeInvalidChars: true });
  }
  if (user.aboutme) {
    messages.push({ type: 'text', data: `אודות: ${sanitizeForSpeech(user.aboutme)}`, removeInvalidChars: true });
  }
  if (user.signature) {
    messages.push({ type: 'text', data: `חתימה: ${sanitizeForSpeech(user.signature)}`, removeInvalidChars: true });
  }
  if (user.postcount != null) {
    messages.push({ type: 'text', data: `מספר הודעות: ${user.postcount}`, removeInvalidChars: true });
  }
  if (user.topiccount != null) {
    messages.push({ type: 'text', data: `מספר נושאים: ${user.topiccount}`, removeInvalidChars: true });
  }
  if (user.followerCount != null) {
    messages.push({ type: 'text', data: `עוקבים: ${user.followerCount}`, removeInvalidChars: true });
  }
  if (user.followingCount != null) {
    messages.push({ type: 'text', data: `עוקב אחרי: ${user.followingCount}`, removeInvalidChars: true });
  }

  return messages;
}

/** בונה שורת הקראה לפריט ברשימת משתמשים. */
function buildUserListItemMessages(user, index, total) {
  const displayName = user.displayname || user.username || 'אנונימי';
  const messages = [
    { type: 'text', data: `משתמש ${index + 1} מתוך ${total}`, removeInvalidChars: true },
    { type: 'text', data: sanitizeForSpeech(displayName), removeInvalidChars: true }
  ];
  if (user.reputation != null) {
    messages.push({ type: 'text', data: `מוניטין: ${user.reputation}`, removeInvalidChars: true });
  }
  if (user.postcount != null) {
    messages.push({ type: 'text', data: `הודעות: ${user.postcount}`, removeInvalidChars: true });
  }
  return messages;
}

/** בונה מערך messages להקראת התראה אישית בודדת מ-/api/notifications. */
function buildNotificationMessages(notif, index, total) {
  const rawText = notif.bodyShort || notif.bodyLong || notif.subject
    || `התראה מאת ${notif.user?.displayname || notif.user?.username || 'הפורום'}`;
  const text = sanitizeForSpeech(rawText);
  const date = new Date(notif.datetimeISO || notif.datetime || Date.now());
  const dateStr = `${String(date.getDate()).padStart(2, '0')}/${String(date.getMonth() + 1).padStart(2, '0')}/${date.getFullYear()}`;
  const readLabel = notif.read ? 'נקראה' : 'חדשה';

  return [
    { type: 'text', data: `התראה ${index + 1} מתוך ${total} - ${readLabel}`, removeInvalidChars: true },
    { type: 'date', data: dateStr },
    { type: 'text', data: text || 'התראה ללא תוכן טקסטואלי', removeInvalidChars: true }
  ];
}

/* ============================================================
 * 4. עזרי ניווט משותפים
 *
 * הערה קריטית: יש לנו שלוחת API אחת בלבד בימות המשיח.
 * לכן אסור להשתמש ב-call.go_to_folder('/xxx') לניווט פנימי - זו
 * פקודה שאומרת לימות "עבור לשלוחה פיזית /xxx" והיא תיכשל עם השגיאה
 * "השלוחה אינה קיימת" כי שלוחה כזו לא קיימת בממשק הניהול.
 * כל הניווט חייב לקרות בתוך הקוד עצמו, כקריאות פונקציה רגילות.
 * ============================================================ */

const NAV_HINT = 'הקישו 9 להבא, 7 לקודם, 0 לחזרה, כוכבית לתפריט הראשי';

function navHintMessage() {
  return { type: 'text', data: NAV_HINT, removeInvalidChars: true };
}

// רמז ניווט ייעודי לתוך אשכול (topicFlow) בלבד - כולל את מקש 8 לסיכום
// הנושא בבינה מלאכותית (ר' aiSummaryFlow).
const TOPIC_NAV_HINT = 'הקישו 9 להבא, 7 לקודם, 8 לסיכום הנושא בבינה מלאכותית, 0 לחזרה, כוכבית לתפריט הראשי';

function topicNavHintMessage() {
  return { type: 'text', data: TOPIC_NAV_HINT, removeInvalidChars: true };
}

/** אפשרויות read סטנדרטיות לתפריטי הקשה (תפריט עם ספרה בודדת). */
const MENU_READ_OPTS = {
  max_digits: 2,
  min_digits: 1,
  sec_wait: 7,
  allow_empty: false,
  block_asterisk_key: false,
  block_zero_key: false
};

/** נזרק ע"י מסך פנימי כדי לאותת "חזור לתפריט הראשי" למרכז השיחה (main loop). */
class GoToMainMenu extends Error {}

/** נזרק כדי לאותת "חזור מסך אחד אחורה" (לרמה שקראה למסך הנוכחי), בשונה
 *  מ-GoToMainMenu שתמיד קופץ עד לתפריט הראשי. כך מקש 0 מתפקד כ"חזרה"
 *  אמיתית רמה אחת (בדיוק כפי שמבטיח רמז הניווט "0 לחזרה"), ולא כקפיצה
 *  מפתיעה לתפריט הראשי - שהייתה הסיבה המרכזית לתחושה ש"הכל קופץ לתפריט
 *  הראשי". כל מסך שפותח מסך-בן עוטף אותו ב-try/catch ל-GoBack וחוזר
 *  להציג את עצמו. */
class GoBack extends Error {}

/** נזרקים מתוך אשכול (topicFlow) כדי לעבור לנושא הבא/הקודם *באותה רשימה*
 *  שממנה נפתח הנושא - נלכדים ע"י מנהל הרשימה (browseTopicList או
 *  notificationsFlow), כדי לאפשר מעבר רציף מנושא לנושא בלי לחזור ידנית
 *  לרשימה ולבחור מחדש (ר' בקשת המשתמש למעבר נוח בין נושאים). */
class NextTopic extends Error {}
class PrevTopic extends Error {}

/** מספר ההודעות בעמוד אשכול ב-NodeBB (ברירת המחדל, postsPerPage). משמש
 *  לחישוב עמוד+אינדקס התחלה כשנכנסים ישירות לפוסט מסוים שעליו התראה
 *  (ר' parseNotificationTarget/notificationsFlow). */
const POSTS_PER_PAGE = 20;

/* ============================================================
 * 5. הראוטר הראשי - שלוחת API יחידה, כל הניווט קורה בתוך הקוד
 * ============================================================ */

const router = YemotRouter({
  printLog: process.env.NODE_ENV !== 'production',
  timeout: 180000,
  uncaughtErrorHandler: async (call, error) => {
    console.error('שגיאה לא מטופלת בשיחה', call.callId, error);
    try {
      await call.id_list_message([
        { type: 'text', data: 'אירעה תקלה זמנית במערכת. אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
      ]);
    } catch (_) { /* השיחה כבר בתהליך סגירה */ }
  }
});

/* ---------- שלוחה 1: פוסטים אחרונים ---------- */

async function recentPostsFlow(call, page) {
  let data;
  try {
    data = await fetchRecentTopics(page);
  } catch (err) {
    console.error('[recentPostsFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע פוסטים אחרונים, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const topics = data.topics || [];
  if (topics.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצאו פוסטים בעת הזו', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  await browseTopicList(call, topics, {
    buildMessages: (t, i, total) => buildTeaserMessages(t, i, total),
    onOpen: (t) => topicFlow(call, t.tid, t.slug || '', 1, 0),
    onNextPage: () => recentPostsFlow(call, page + 1),
    onPrevPage: page > 1 ? () => recentPostsFlow(call, page - 1) : null,
    context: `recentposts:${page}`
  });
}

/* ---------- שלוחה 2: נושאים אחרונים ---------- */

async function recentTopicsFlow(call, page) {
  let data;
  try {
    data = await fetchNewestTopics(page);
  } catch (err) {
    console.error('[recentTopicsFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע נושאים אחרונים, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const topics = parseNewestTopicsResponse(data);

  if (topics.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצאו נושאים בעת הזו', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  await browseTopicList(call, topics, {
    onOpen: (t) => topicFlow(call, t.tid, t.slug || '', 1, 0),
    onNextPage: () => recentTopicsFlow(call, page + 1),
    onPrevPage: page > 1 ? () => recentTopicsFlow(call, page - 1) : null,
    context: `recenttopics:${page}`,
    itemLabel: 'נושא'
  });
}

/* ---------- שלוחה 9: הגדרות אישיות ---------- */

async function settingsFlow(call) {
  const choice = await call.read([
    { type: 'text', data: 'הגדרות אישיות', removeInvalidChars: true },
    { type: 'text', data: 'להרשמה או הסרה מצינתוקים על התראות חדשות הקישו 1', removeInvalidChars: true },
    { type: 'text', data: 'להזנת שם משתמש וסיסמא לפורום דרך הטלפון הקישו 2', removeInvalidChars: true },
    { type: 'text', data: 'להזנת מפתח בינה מלאכותית לסיכום נושאים דרך הטלפון הקישו 3', removeInvalidChars: true },
    { type: 'text', data: 'לחזרה לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
  ], 'tap', { ...MENU_READ_OPTS, max_digits: 1 });

  if (choice === '1') return tzintukSettingsFlow(call);
  if (choice === '2') return credentialsEntryFlow(call);
  if (choice === '3') return aiKeyEntryFlow(call);
  throw new GoToMainMenu();
}

/**
 * שלוחה 9->2: הזנת שם משתמש וסיסמא לפורום דרך הטלפון בלבד, ללא מקלדת מחשב -
 * למשל למשתמש שנרשם לפורום בעצמו (לא דרך אתר ההרשמה שלנו) ורוצה לשייך את
 * מספר הטלפון שלו לחשבון הקיים כדי להשתמש בשלוחה 5 (התראות)/9->1 (צינתוקים).
 * שימוש במודול הקלדת הטקסט הרשמי המובנה של ימות המשיח - מצב tap עם
 * typing_playback_mode='EnglishKeyboard'. התוצאה נשמרת דרך saveUserCredentials
 * הקיים ב-userStore.js, בדיוק כמו שהיא נשמרת מהטופס באתר ההרשמה.
 */
async function credentialsEntryFlow(call) {
  const username = await call.read([
    { type: 'text', data: 'הזנת שם משתמש וסיסמא לפורום', removeInvalidChars: true },
    { type: 'text', data: 'אנא הקישו את שם המשתמש שלכם בפורום באמצעות מקלדת הטלפון, ולאחר מכן הקישו סולמית פעמיים לסיום', removeInvalidChars: true }
  ], 'tap', { max_digits: 40, min_digits: 1, sec_wait: 20, typing_playback_mode: 'EnglishKeyboard' });

  if (!username) {
    return call.id_list_message([
      { type: 'text', data: 'לא הוזן שם משתמש, הפעולה בוטלה', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const password = await call.read([
    { type: 'text', data: 'כעת הקישו את הסיסמא שלכם בפורום, ולאחר מכן הקישו סולמית פעמיים לסיום', removeInvalidChars: true }
  ], 'tap', { max_digits: 40, min_digits: 1, sec_wait: 20, typing_playback_mode: 'EnglishKeyboard' });

  if (!password) {
    return call.id_list_message([
      { type: 'text', data: 'לא הוזנה סיסמא, הפעולה בוטלה', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  try {
    await saveUserCredentials(call.phone, username, password, FORUM_SYSTEM_ID);
  } catch (err) {
    console.error('[credentialsEntryFlow] שגיאה בשמירת פרטי התחברות', err.message);
    return call.id_list_message([
      { type: 'text', data: 'אירעה שגיאה בשמירת הפרטים, אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  return call.id_list_message([
    { type: 'text', data: 'הפרטים נשמרו בהצלחה, כעת תוכלו להשתמש בשלוחת ההתראות ובצינתוקים', removeInvalidChars: true }
  ], { prependToNextAction: true });
}

/**
 * שלוחה 9->3: הזנת מפתח (או מספר מפתחות) Gemini API דרך הטלפון בלבד, ללא
 * מקלדת מחשב - באותה שיטת הקלדה כמו credentialsEntryFlow. נשמר דרך
 * saveAiKeys ב-aiKeyStore.js, לפי מספר הטלפון בלבד (ללא תלות בפורום) - כך
 * שמפתח שהוזן פעם אחת זמין מיד לסיכום נושאים בכל אחד מהפורומים הנתמכים.
 * תמיכה במספר מפתחות: ניתן להקיש כמה מפתחות ברצף, מופרדים בפסיק, כדי
 * לאפשר fallback אוטומטי אם מפתח אחד עובר את המכסה החינמית.
 */
async function aiKeyEntryFlow(call) {
  const rawKeys = await call.read([
    { type: 'text', data: 'הזנת מפתח בינה מלאכותית לסיכום נושאים', removeInvalidChars: true },
    { type: 'text', data: 'אנא הקישו את מפתח ה-API של גוגל ג׳מיני שלכם באמצעות מקלדת הטלפון, ולאחר מכן הקישו סולמית פעמיים לסיום. ניתן להזין כמה מפתחות ברצף, מופרדים בפסיק', removeInvalidChars: true }
  ], 'tap', { max_digits: 200, min_digits: 1, sec_wait: 20, typing_playback_mode: 'EnglishKeyboard' });

  if (!rawKeys) {
    return call.id_list_message([
      { type: 'text', data: 'לא הוזן מפתח, הפעולה בוטלה', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  try {
    await saveAiKeys(call.phone, rawKeys);
  } catch (err) {
    console.error('[aiKeyEntryFlow] שגיאה בשמירת מפתח/מפתחות AI', err.message);
    return call.id_list_message([
      { type: 'text', data: 'אירעה שגיאה בשמירת המפתח, אנא ודאו שהזנתם מפתח תקין ונסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  return call.id_list_message([
    { type: 'text', data: 'המפתח נשמר בהצלחה, כעת תוכלו להשתמש בסיכום נושאים בבינה מלאכותית בתוך אשכול', removeInvalidChars: true }
  ], { prependToNextAction: true });
}

/** שלוחה 9->1: הרשמה/הסרה מצינתוקים, מחוברת בפועל למנגנון רשימות הצינתוק
 *  החינמיות (ר' תיעוד מפורט ב-tzintukListManager.js). */
async function tzintukSettingsFlow(call) {
  let creds;
  try {
    creds = await getUserCredentials(call.phone, FORUM_SYSTEM_ID);
  } catch (err) {
    console.error('[tzintukSettingsFlow] שגיאה בשליפת פרטי משתמש', err.message);
    return call.id_list_message([
      { type: 'text', data: 'שירות ההגדרות אינו זמין כרגע, אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  if (!creds) {
    return call.id_list_message([
      { type: 'text', data: 'מספר הטלפון שלכם אינו רשום עדיין לפורום', removeInvalidChars: true },
      { type: 'text', data: 'כדי להירשם, אנא היכנסו לאתר ההרשמה ומלאו את הפרטים שלכם בפורום, או הקישו 2 בתפריט ההגדרות להזנת הפרטים דרך הטלפון', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  let sub;
  try {
    sub = await getTzintukSubscription(call.phone, FORUM_SYSTEM_ID);
  } catch (err) {
    console.error('[tzintukSettingsFlow] שגיאה בשליפת מצב הרשמה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'שירות ההגדרות אינו זמין כרגע, אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const isSubscribed = !!sub?.enabled;

  // רענון שקוף של מצב ההצטרפות בפועל אם המשתמש רשום אך עדיין לא אישר.
  if (isSubscribed && sub?.tzintukListId && !sub?.listJoined) {
    try {
      const joined = await checkListJoined(sub.tzintukListId, call.phone);
      if (joined) await markTzintukListJoined(call.phone, FORUM_SYSTEM_ID);
    } catch (err) {
      console.error('[tzintukSettingsFlow] שגיאה ברענון מצב הצטרפות', err.message);
    }
  }

  const choice = await call.read([
    { type: 'text', data: isSubscribed ? 'אתם רשומים כרגע לצינתוקים על התראות חדשות' : 'אינכם רשומים כרגע לצינתוקים על התראות חדשות', removeInvalidChars: true },
    { type: 'text', data: isSubscribed ? 'להסרה מצינתוקים הקישו 1' : 'להרשמה לצינתוקים הקישו 1', removeInvalidChars: true },
    { type: 'text', data: 'לחזרה לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
  ], 'tap', { ...MENU_READ_OPTS, max_digits: 1 });

  if (choice !== '1') throw new GoToMainMenu();

  try {
    if (isSubscribed) {
      const existing = await getTzintukSubscription(call.phone, FORUM_SYSTEM_ID);
      await unsubscribeFromTzintuk(call.phone, FORUM_SYSTEM_ID);
      if (existing?.tzintukListId) {
        try { await resetTzintukList(existing.tzintukListId); }
        catch (err) { console.error('[tzintukSettingsFlow] שגיאה באיפוס רשימת צינתוק', err.message); }
      }
      await call.id_list_message([
        { type: 'text', data: 'הוסרתם בהצלחה מצינתוקים על התראות חדשות', removeInvalidChars: true }
      ], { prependToNextAction: true });
    } else {
      await subscribeToTzintuk(call.phone, FORUM_SYSTEM_ID);
      let extensionNumber = null;
      try {
        const result = await getOrCreateTzintukListId(call.phone, FORUM_SYSTEM_ID, {
          getTzintukSubscription,
          setTzintukListId
        });
        extensionNumber = result?.extensionNumber || null;
      } catch (err) {
        console.error('[tzintukSettingsFlow] שגיאה ביצירת שלוחת הצטרפות לצינתוק', err.message);
      }

      const messages = [
        { type: 'text', data: 'נרשמתם בהצלחה לצינתוקים על התראות חדשות', removeInvalidChars: true }
      ];
      if (extensionNumber) {
        messages.push({ type: 'text', data: `כדי לאשר את ההרשמה בפועל, יש לחייג בנפרד למספר השלוחה ${extensionNumber} ולהקיש 1`, removeInvalidChars: true });
      } else {
        messages.push({ type: 'text', data: 'ההרשמה נשמרה, אך יצירת שלוחת האישור נכשלה כרגע - נסו להיכנס לתפריט הזה שוב מאוחר יותר', removeInvalidChars: true });
      }
      await call.id_list_message(messages, { prependToNextAction: true });
    }
  } catch (err) {
    console.error('[tzintukSettingsFlow] שגיאה בעדכון הרשמה לצינתוקים', err.message);
    return call.id_list_message([
      { type: 'text', data: 'אירעה שגיאה בעדכון ההרשמה, אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  throw new GoToMainMenu();
}

/**
 * מכריז "יש לך X התראות חדשות" בתפריט הראשי, *לפני* שהמשתמש בוחר שלוחה -
 * תיקון באג: בעבר ההכרזה הזו קרתה בתוך שלוחה 5 עצמה (notificationsFlow),
 * כלומר אחרי שהמשתמש כבר היה שם - חסרת תכלית. המיקום הנכון הוא בתפריט
 * הראשי, כדי להנחות אותו *להיכנס* לשלוחה 5. רצה פעם אחת בלבד בתחילת השיחה.
 */
async function announceNewNotifications(call) {
  try {
    const sub = await getTzintukSubscription(call.phone, FORUM_SYSTEM_ID);
    if (!sub?.enabled) return;

    const creds = await getUserCredentials(call.phone, FORUM_SYSTEM_ID);
    if (!creds) return;

    const userCookie = await loginAsUser(creds.username, creds.password);
    const data = await fetchUserNotifications(userCookie);
    const notifications = data?.notifications || [];

    // תיקון מהותי: סופרים רק התראות ש*לא נקראו בפועל* (read !== true), ולא
    // כל התראה שנוצרה מאז ההרשמה לפי timestamp (ר' countUnread ובקשת המשתמש).
    const newCount = countUnread(notifications);

    if (newCount > 0) {
      // prependToNextAction: true - ההודעה תושמע לפני ה-read של תפריט
      // הראשי (שמתבצע מיד אחרי הקריאה לפונקציה זו), *באותו* תור HTTP -
      // ולא מסיימת את התור בעצמה. כך אין עוד "ניתוק" אחרי ההכרזה.
      await call.id_list_message([
        { type: 'text', data: 'יש לך', removeInvalidChars: true },
        { type: 'number', data: String(newCount) },
        { type: 'text', data: newCount === 1 ? 'התראה שלא נקראה, לשמיעה הקישו 5' : 'התראות שלא נקראו, לשמיעה הקישו 5', removeInvalidChars: true }
      ], { prependToNextAction: true });
    }
  } catch (err) {
    console.error('[announceNewNotifications] שגיאה בבדיקת מונה התראות חדשות', err.message);
  }
}

/* ---------- שלוחה 5: התראות אישיות ---------- */

async function notificationsFlow(call) {
  let creds;
  try {
    creds = await getUserCredentials(call.phone, FORUM_SYSTEM_ID);
  } catch (err) {
    console.error('[notificationsFlow] שגיאה בשליפת פרטי משתמש', err.message);
    return call.id_list_message([
      { type: 'text', data: 'שירות ההתראות אינו זמין כרגע, אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  if (!creds) {
    return call.id_list_message([
      { type: 'text', data: 'מספר הטלפון שלכם אינו רשום לשירות ההתראות', removeInvalidChars: true },
      { type: 'text', data: 'כדי להירשם, אנא היכנסו ��א��ר ההרשמה ומלאו את הפרטים שלכם בפורום', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  let userCookie;
  try {
    userCookie = await loginAsUser(creds.username, creds.password);
  } catch (err) {
    console.error('[notificationsFlow] שגיאת התחברות למשתמש', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן היה להתחבר לחשבון שלכם בפורום, אנא ודאו שהפרטים שהזנתם באתר ההרשמה נכונים', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  let data;
  try {
    data = await fetchUserNotifications(userCookie);
  } catch (err) {
    console.error('[notificationsFlow] שגיאה בשליפת התראות', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את ההתראות שלכם, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const notifications = data?.notifications || [];

  if (notifications.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'אין לכם כרגע התראות בפורום', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  // הכרזת מספר ההתראות שלא נקראו (המונה האמיתי) לפני שמתחילים - כך המשתמש
  // יודע כמה באמת ממתינות לו, בנפרד מסך כל ההתראות ההיסטוריות שנשמרות.
  const unreadCount = countUnread(notifications);
  await call.id_list_message([
    { type: 'text', data: unreadCount > 0
        ? `יש לכם ${unreadCount} התראות שלא נקראו, מתוך ${notifications.length} התראות אחרונות`
        : `אין התראות שלא נקראו, נשמיע את ${notifications.length} ההתראות האחרונות`,
      removeInvalidChars: true }
  ], { prependToNextAction: true });

  // סימון "נקרא בטלפון": כל התראה שהמשתמש שומע מסומנת כנקראה בפורום (best-
  // effort), פעם אחת בלבד, כדי שהמונה יירד בהתאם למה שכבר שמע (ר' בקשת
  // המשתמש: "את חלקם שמעתי דרך הפלאפון").
  const markedRead = new Set();

  let i = 0;
  while (i < notifications.length) {
    const notif = notifications[i];
    if (notif?.nid != null && !markedRead.has(notif.nid)) {
      markedRead.add(notif.nid);
      markNotificationsRead(userCookie, [notif.nid]).catch(() => {});
    }

    const target = parseNotificationTarget(notif);
    const messages = [...buildNotificationMessages(notif, i, notifications.length)];
    if (target) {
      messages.push({ type: 'text', data: 'להיכנס לנושא שעליו ההתראה הקישו 1', removeInvalidChars: true });
    }
    messages.push({ type: 'text', data: 'הקישו 9 להתראה הבאה, 7 לקודמת, 0 לתפריט הראשי', removeInvalidChars: true });

    const key = await call.read(messages, 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });

    if (key === '1' && target) {
      // כניסה לנושא שעליו ההתראה, ישירות לעמוד/הודעה הרלוונטיים אם ידועים.
      const startPage = target.postIndex ? Math.max(1, Math.ceil(target.postIndex / POSTS_PER_PAGE)) : 1;
      const startIdx = target.postIndex ? (target.postIndex - 1) % POSTS_PER_PAGE : 0;
      try {
        await topicFlow(call, target.tid, target.slug, startPage, startIdx);
      } catch (err) {
        if (err instanceof GoToMainMenu) throw err;
        // GoBack/NextTopic/PrevTopic מתוך הנושא - חוזרים לרשימת ההתראות
        // באותו מקום, במקום לקפוץ לתפריט הראשי.
        if (!(err instanceof GoBack || err instanceof NextTopic || err instanceof PrevTopic)) throw err;
      }
      continue;
    }
    if (key === '9') { i++; continue; }
    if (key === '7') { i = Math.max(0, i - 1); continue; }
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();
    // הקשה לא מזוהה / שתיקה - חוזר על אותה התראה (re-prompt), בלי דילוג לא צפוי.
    continue;
  }

  for (;;) {
    const endKey = await call.read([
      { type: 'text', data: 'הגעתם לסוף רשימת ההתראות', removeInvalidChars: true },
      { type: 'text', data: 'לחזרה להתחלת הרשימה הקישו 7, לתפריט הראשי הקישו 0 או כוכבית', removeInvalidChars: true }
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });

    if (endKey === '7') return notificationsFlow(call);
    if (endKey === '0' || endKey === '*') throw new GoToMainMenu();
    // הקשה אחרת - חוזר על אותה הודעת סיום (re-prompt).
  }
}

/* ---------- שלוחה 4: חיפוש קולי ---------- */

const VOICE_SEARCH_EXTENSION_NUMBER = '8';
const VOICE_SEARCH_EXTENSION_TITLE = 'VoiceSearchRecordings';
const VOICE_SEARCH_RECORD_PATH = `/${VOICE_SEARCH_EXTENSION_NUMBER}`;
const VOICE_SEARCH_MGMT_PATH = `ivr2:/${VOICE_SEARCH_EXTENSION_NUMBER}`;

let recordingFolderEnsured = false;

async function ensureRecordingFolder() {
  if (recordingFolderEnsured) return;
  const token = process.env.YEMOT_MANAGEMENT_TOKEN;
  if (!token) {
    throw new Error('YEMOT_MANAGEMENT_TOKEN לא מוגדר בסביבה - לא ניתן לוודא תיקיית הקלטות');
  }

  const { data: checkData } = await axios.get(`${YEMOT_MANAGEMENT_BASE}/CheckIfFolderExists`, {
    params: { token, path: VOICE_SEARCH_MGMT_PATH },
    timeout: 10000
  });

  if (checkData?.folderExists) {
    recordingFolderEnsured = true;
    return;
  }

  console.log(`[voiceSearch] תת-שלוחת ההקלטות ${VOICE_SEARCH_MGMT_PATH} אינה קיימת, יוצר אוטומטית`);
  const { data: updateData } = await axios.get(`${YEMOT_MANAGEMENT_BASE}/UpdateExtension`, {
    params: {
      token,
      path: VOICE_SEARCH_MGMT_PATH,
      type: 'playfile',
      title: VOICE_SEARCH_EXTENSION_TITLE
    },
    timeout: 10000
  });

  if (updateData?.responseStatus && updateData.responseStatus !== 'OK') {
    throw new Error(`יצירת תת-שלוחת ההקלטות ${VOICE_SEARCH_MGMT_PATH} נכשלה: ${updateData.message || JSON.stringify(updateData)}`);
  }

  const { data: verifyData } = await axios.get(`${YEMOT_MANAGEMENT_BASE}/CheckIfFolderExists`, {
    params: { token, path: VOICE_SEARCH_MGMT_PATH },
    timeout: 10000
  });
  if (!verifyData?.folderExists) {
    throw new Error(`תת-שלוחת ההקלטות ${VOICE_SEARCH_MGMT_PATH} עדיין לא קיימת לאחר ניסיון היצירה`);
  }
  recordingFolderEnsured = true;
}

/* ---------- שלוחה 6 (צ'אטים אישיים): תשתית הקלטה/תמלול נפרדת ---------- */

const CHAT_RECORD_EXTENSION_NUMBER = '10';
const CHAT_RECORD_EXTENSION_TITLE = 'ChatReplyRecordings';
const CHAT_RECORD_MGMT_PATH = `ivr2:/${CHAT_RECORD_EXTENSION_NUMBER}`;
let chatRecordingFolderEnsured = false;

async function ensureChatRecordingFolder() {
  if (chatRecordingFolderEnsured) return;
  const token = process.env.YEMOT_MANAGEMENT_TOKEN;
  if (!token) {
    throw new Error('YEMOT_MANAGEMENT_TOKEN לא מוגדר בסביבה - לא ניתן לוודא תיקיית הקלטות תגובה');
  }
  const { data: checkData } = await axios.get(`${YEMOT_MANAGEMENT_BASE}/CheckIfFolderExists`, {
    params: { token, path: CHAT_RECORD_MGMT_PATH },
    timeout: 10000
  });
  if (checkData?.folderExists) {
    chatRecordingFolderEnsured = true;
    return;
  }
  console.log(`[chatFlow] תת-שלוחת הקלטות התגובה ${CHAT_RECORD_MGMT_PATH} אינה קיימת, יוצר אוטומטית`);
  const { data: updateData } = await axios.get(`${YEMOT_MANAGEMENT_BASE}/UpdateExtension`, {
    params: { token, path: CHAT_RECORD_MGMT_PATH, type: 'playfile', title: CHAT_RECORD_EXTENSION_TITLE },
    timeout: 10000
  });
  if (updateData?.responseStatus && updateData.responseStatus !== 'OK') {
    throw new Error(`יצירת תת-שלוחת ${CHAT_RECORD_MGMT_PATH} נכשלה: ${updateData.message || JSON.stringify(updateData)}`);
  }
  const { data: verifyData } = await axios.get(`${YEMOT_MANAGEMENT_BASE}/CheckIfFolderExists`, {
    params: { token, path: CHAT_RECORD_MGMT_PATH },
    timeout: 10000
  });
  if (!verifyData?.folderExists) {
    throw new Error(`תת-שלוחת ${CHAT_RECORD_MGMT_PATH} עדיין לא קיימת לאחר ניסיון היצירה`);
  }
  chatRecordingFolderEnsured = true;
}

async function transcribeViaRecording(recordResult) {
  if (!recordResult || typeof recordResult !== 'string') {
    throw new Error(`call.read('record') לא החזיר נתיב קובץ תקין (קיבלנו: ${JSON.stringify(recordResult)})`);
  }
  const normalizedRelativePath = recordResult.replace(/\/{2,}/g, '/').replace(/^\/+/, '');
  const recordingPath = `ivr2:/${normalizedRelativePath}`;
  const wavBuffer = await downloadRecording(recordingPath);
  return transcribeRecording(wavBuffer);
}

const { chatsFlow } = createChatFlow({
  http,
  FORUM_SYSTEM_ID,
  loginAsUser,
  sanitizeForSpeech,
  getUserCredentials,
  GoToMainMenu,
  MENU_READ_OPTS,
  navHintMessage,
  transcribeViaRecording,
  chatRecordSubExtNumber: CHAT_RECORD_EXTENSION_NUMBER,
  ensureChatRecordingFolder
});

async function voiceSearchFlow(call) {
  try {
    await ensureRecordingFolder();
  } catch (err) {
    console.error('[voiceSearchFlow] שגיאה בוידוא תיקיית הקלטות', err.message);
    return call.id_list_message([
      { type: 'text', data: 'שירות החיפוש הקולי אינו זמין כרגע, אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const recordResult = await call.read([
    { type: 'text', data: 'חיפוש קולי בפורום', removeInvalidChars: true },
    { type: 'text', data: 'אנא אמרו את מה שתרצו לחפש לאחר הצליל, ובסיום הקישו סולמית', removeInvalidChars: true }
  ], 'record', {
    path: VOICE_SEARCH_RECORD_PATH,
    no_confirm_menu: true,
    min_length: 1,
    max_length: 20
  });

  let queryText;
  try {
    if (!recordResult || typeof recordResult !== 'string') {
      throw new Error(`call.read('record') לא החזיר נתיב קובץ תקין (קיבלנו: ${JSON.stringify(recordResult)})`);
    }
    const normalizedRelativePath = recordResult.replace(/\/{2,}/g, '/').replace(/^\/+/, '');
    const recordingPath = `ivr2:/${normalizedRelativePath}`;
    const wavBuffer = await downloadRecording(recordingPath);
    queryText = await transcribeRecording(wavBuffer);
  } catch (err) {
    console.error('[voiceSearchFlow] שגיאת תמלול', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן היה לתמלל את ההקלטה כרגע, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  if (!queryText) {
    return call.id_list_message([
      { type: 'text', data: 'לא זוהה דיבור בהקלטה, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  let data;
  try {
    data = await fetchSearchResults(queryText, 1);
  } catch (err) {
    console.error('[voiceSearchFlow] שגיאת חיפוש', err.message);
    return call.id_list_message([
      { type: 'text', data: 'החיפוש נכשל כרגע, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const topics = parseNewestTopicsResponse(data);

  if (topics.length === 0) {
    return call.id_list_message([
      { type: 'text', data: `לא נמצאו תוצאות עבור: ${sanitizeForSpeech(queryText)}`, removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  await call.id_list_message([
    { type: 'text', data: `נמצאו ${topics.length} תוצאות עבור: ${sanitizeForSpeech(queryText)}`, removeInvalidChars: true }
  ], { prependToNextAction: true });

  await browseTopicList(call, topics, {
    onOpen: (t) => topicFlow(call, t.tid, t.slug || '', 1, 0),
    onNextPage: () => voiceSearchResultsPage(call, queryText, 2),
    onPrevPage: null,
    context: `voicesearch:${queryText}:1`,
    itemLabel: 'נושא'
  });
}

async function voiceSearchResultsPage(call, queryText, page) {
  let data;
  try {
    data = await fetchSearchResults(queryText, page);
  } catch (err) {
    console.error('[voiceSearchResultsPage] שגיאת חיפוש', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון את העמוד הבא כרגע, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const topics = parseNewestTopicsResponse(data);
  if (topics.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'אין תוצאות נוספות', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  await browseTopicList(call, topics, {
    onOpen: (t) => topicFlow(call, t.tid, t.slug || '', 1, 0),
    onNextPage: () => voiceSearchResultsPage(call, queryText, page + 1),
    onPrevPage: page > 1 ? () => voiceSearchResultsPage(call, queryText, page - 1) : null,
    context: `voicesearch:${queryText}:${page}`,
    itemLabel: 'נושא'
  });
}

/**
 * זרימת עיון גנרית ברשימת נושאים.
 */
async function browseTopicList(call, topics, { onOpen, onNextPage, onPrevPage, context, buildMessages, itemLabel }) {
  // תיקון: "פריט X מתוך X" היה גנרי מדי ולא הבהיר למשתמש האם הוא מאזין
  // לרשימת פוסטים אחרונים, נושאים אחרונים או תוצאות חיפוש. עכשיו כל קורא
  // ל-browseTopicList מעביר itemLabel מתאים ("פוסט"/"נושא"), עם "נושא"
  // כברירת מחדל (משמש גם את recentTopicsFlow וגם את תוצאות החיפוש הקולי).
  const label = itemLabel || 'נושא';
  const buildFn = buildMessages || ((topic, i, total) => [
    { type: 'text', data: `${label} ${i + 1} מתוך ${total}`, removeInvalidChars: true },
    ...buildTopicHeaderMessages(topic)
  ]);

  let i = 0;
  while (i < topics.length) {
    const topic = topics[i];
    const messages = [
      ...(await buildFn(topic, i, topics.length)),
      { type: 'text', data: 'לפתיחה הקישו 1', removeInvalidChars: true },
      navHintMessage()
    ];

    // תיקון: allow_empty היה false (ברירת המחדל של MENU_READ_OPTS), כך
    // ש-sec_wait (7 שניות) ללא הקשה כלל נחשב לקריאה לא תקינה וקפץ ישירות
    // לתפריט הראשי במקום פשוט לחזור על אותו נושא - בדיוק כמו הקשה לא
    // מזוהה. עכשיו גם שתיקה (timeout) מטופלת כ"הקשה לא מזוהה" וחוזרת על
    // אותו פריט, בהתאם להערה למטה.
    const key = await call.read(messages, 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });

    if (key === '1') {
      // פתיחת הנושא, עם תמיכה במעבר רציף מנושא לנושא: אם המשתמש הגיע לסוף
      // הנושא והקיש "לנושא הבא" (NextTopic) - פותחים כאן את הנושא הבא ברשימה
      // בלי לחזור ולבחור ידנית. GoBack מהנושא מחזיר לרשימה באותו מקום.
      let openIdx = i;
      for (;;) {
        try {
          await onOpen(topics[openIdx]);
          i = openIdx;
          break;
        } catch (err) {
          if (err instanceof GoBack) { i = openIdx; break; }
          if (err instanceof NextTopic) {
            if (openIdx + 1 < topics.length) { openIdx++; continue; }
            if (onNextPage) return onNextPage();
            i = openIdx; break; // אין נושא הבא ואין עמוד הבא - נשארים ברשימה
          }
          if (err instanceof PrevTopic) {
            if (openIdx > 0) { openIdx--; continue; }
            i = openIdx; break;
          }
          throw err; // GoToMainMenu או שגיאה אמיתית - עולה למעלה
        }
      }
      continue;
    }
    if (key === '9') { i++; continue; }
    if (key === '7') { i = Math.max(0, i - 1); continue; }
    // מקש 0 = חזרה רמה אחת אחורה (GoBack) ולא קפיצה ישירה לתפריט הראשי -
    // הרמה שקראה לרשימה הזו (קטגוריה / התפריט הראשי) תלכוד ותציג את עצמה.
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();
    // הקשה לא מזוהה (או שתיקה/timeout) חוזרת על הפריט הנוכחי (re-prompt).
    continue;
  }

  // תיקון ניווט (5ה): רק '0'/'*' (במפורש) גורמים למעבר לתפריט הראשי במסך
  // סוף-רשימה; כל הקשה אחרת (כולל 9/7 כשאין עמוד הבא/קודם בפועל) חוזרת
  // על אותה הודעת סיום, ולא "בורחת" לתפריט הראשי.
  for (;;) {
    const nextKey = await call.read([
      { type: 'text', data: 'הגעתם לסוף הרשימה בעמוד הנוכחי', removeInvalidChars: true },
      { type: 'text', data: onNextPage ? 'לעמוד הבא הקישו 9' : '', removeInvalidChars: true },
      { type: 'text', data: onPrevPage ? 'לעמוד הקודם הקישו 7' : '', removeInvalidChars: true },
      { type: 'text', data: 'לחזרה הקישו 0, לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '0' });

    if (nextKey === '9' && onNextPage) return onNextPage();
    if (nextKey === '7' && onPrevPage) return onPrevPage();
    if (nextKey === '0') throw new GoBack();
    if (nextKey === '*') throw new GoToMainMenu();
    // הקשה אחרת (כולל 9/7 לא רלוונטיים כרגע) - חוזר על אותה הודעת סיום.
  }
}

/* ---------- קטגוריות ---------- */

async function categoriesFlow(call) {
  let data;
  try {
    data = await fetchCategories();
  } catch (err) {
    console.error('[categoriesFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את רשימת הקטגוריות, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const categories = flattenCategoryTree(data.categories || []);
  if (categories.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצאו קטגוריות', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  let i = 0;
  for (;;) {
    // הגענו לסוף הרשימה: לא קופצים לתפריט הראשי מעצמנו (זו הייתה סיבה נוספת
    // ל"קפיצות" לא צפויות) - מציעים לחזור להתחלה או לצאת במפורש.
    if (i >= categories.length) {
      const endKey = await call.read([
        { type: 'text', data: 'הגעתם לסוף רשימת הקטגוריות', removeInvalidChars: true },
        { type: 'text', data: 'לחזרה להתחלת הרשימה הקישו 7, לתפריט הראשי הקישו 0 או כוכבית', removeInvalidChars: true }
      ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });
      if (endKey === '7') { i = 0; continue; }
      if (endKey === '0' || endKey === '*') throw new GoToMainMenu();
      continue;
    }

    const cat = categories[i];
    const depthLabel = cat._depth > 0 ? `תת-קטגוריה ברמה ${cat._depth}: ` : '';
    const key = await call.read([
      { type: 'text', data: `קטגוריה ${i + 1} מתוך ${categories.length}`, removeInvalidChars: true },
      { type: 'text', data: `${depthLabel}${sanitizeForSpeech(cat.name)}`, removeInvalidChars: true },
      { type: 'text', data: 'לכניסה הקישו 1', removeInvalidChars: true },
      navHintMessage()
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });

    if (key === '1') {
      try {
        await categoryFlow(call, cat.cid, cat.slug || '', 1, cat.name);
      } catch (err) {
        // GoBack מתוך הקטגוריה - נשארים ברשימת הקטגוריות באותו מקום.
        if (!(err instanceof GoBack)) throw err;
      }
      continue;
    }
    if (key === '9') { i++; continue; }
    if (key === '7') { i = Math.max(0, i - 1); continue; }
    // הרשימה הזו נמצאת רמה אחת מתחת לתפריט הראשי, ולכן 0 = תפריט ראשי.
    if (key === '0' || key === '*') throw new GoToMainMenu();
    // הקשה לא מזוהה חוזרת על הפריט הנוכחי (re-prompt).
    continue;
  }
}

async function categoryFlow(call, cid, slugParam, page, catName) {
  let data;
  try {
    data = await fetchCategoryTopics(cid, slugParam, page);
  } catch (err) {
    console.error('[categoryFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את תוכן הקטגוריה, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const topics = data.topics || [];
  const children = (data.children || []).filter((c) => !c.disabled);
  const name = catName || data.name || '';

  const hasTopics = topics.length > 0;
  const hasChildren = children.length > 0;

  if (!hasTopics && !hasChildren) {
    return call.id_list_message([
      { type: 'text', data: 'אין אשכולות או תתי-קטגוריות בקטגוריה זו כרגע', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  // מצב 2: רק תתי-קטגוריות, אין אשכולות ישירים - נכנסים ישר לרשימת תתי-הקטגוריות.
  if (!hasTopics && hasChildren) {
    return subcategoriesFlow(call, children, name);
  }

  // מצב 3: גם וגם - תפריט בחירה בין אשכולות בקטגוריה לתתי-קטגוריות.
  if (hasTopics && hasChildren && page === 1) {
    const key = await call.read([
      { type: 'text', data: `בקטגוריה ${sanitizeForSpeech(name)} יש גם אשכולות וגם תתי-קטגוריות`, removeInvalidChars: true },
      { type: 'text', data: 'לאשכולות בקטגוריה הקישו 1', removeInvalidChars: true },
      { type: 'text', data: 'לתתי-קטגוריות הקישו 2', removeInvalidChars: true },
      { type: 'text', data: 'לחזרה לרשימת הקטגוריות הקישו 0', removeInvalidChars: true }
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1 });

    if (key === '2') return subcategoriesFlow(call, children, name);
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();
    // כל הקשה אחרת (כולל 1) ממשיכה להצגת האשכולות הישירים למטה
  }

  // מצב 1 (או המשך מצב 3 אחרי בחירת "אשכולות"): הצגת האשכולות הישירים בקטגוריה.
  await browseTopicList(call, topics, {
    onOpen: (t) => topicFlow(call, t.tid, t.slug || '', 1, 0),
    onNextPage: () => categoryFlow(call, cid, slugParam, page + 1, name),
    onPrevPage: page > 1 ? () => categoryFlow(call, cid, slugParam, page - 1, name) : null,
    context: `category:${cid}:${page}`,
    itemLabel: 'נושא'
  });
}

async function subcategoriesFlow(call, children, parentName) {
  let i = 0;
  for (;;) {
    if (i >= children.length) {
      const endKey = await call.read([
        { type: 'text', data: 'הגעתם לסוף רשימת תתי-הקטגוריות', removeInvalidChars: true },
        { type: 'text', data: 'לחזרה להתחלת הרשימה הקישו 7, לחזרה הקישו 0, לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
      ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });
      if (endKey === '7') { i = 0; continue; }
      if (endKey === '0') throw new GoBack();
      if (endKey === '*') throw new GoToMainMenu();
      continue;
    }

    const sub = children[i];
    const key = await call.read([
      { type: 'text', data: `תת-קטגוריה ${i + 1} מתוך ${children.length} ב${sanitizeForSpeech(parentName)}`, removeInvalidChars: true },
      { type: 'text', data: sanitizeForSpeech(sub.name), removeInvalidChars: true },
      { type: 'text', data: 'לכניסה הקישו 1', removeInvalidChars: true },
      navHintMessage()
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });

    if (key === '1') {
      try {
        await categoryFlow(call, sub.cid, sub.slug || '', 1, sub.name);
      } catch (err) {
        // GoBack מתוך תת-הקטגוריה - נשארים ברשימת תתי-הקטגוריות באותו מקום.
        if (!(err instanceof GoBack)) throw err;
      }
      continue;
    }
    if (key === '9') { i++; continue; }
    if (key === '7') { i = Math.max(0, i - 1); continue; }
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();
    // הקשה לא מזוהה חוזרת על הפריט הנוכחי (re-prompt).
    continue;
  }
}

/**
 * סיכום נושא (אשכול) שלם בבינה מלאכותית - מופעל ממקש 8 בתוך topicFlow.
 * מפתחות ה-API נשלפים לפי מספר הטלפון של המתקשר (ר' aiKeyStore.js) - הוזנו
 * מראש באתר ההרשמה. אם אין מפתח, המשתמש מופנה בהודעה קולית לאתר ההרשמה.
 */
const MAX_SUMMARY_PAGES = 10;

async function aiSummaryFlow(call, tid, slugParam, firstPageData) {
  let keys = [];
  try {
    keys = await getAiKeys(call.phone);
  } catch (err) {
    console.error('[aiSummaryFlow] שגיאה בשליפת מפתחות AI', err.message);
  }

  if (!keys || keys.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצא מפתח בינה מלאכותית עבור המספר שלכם', removeInvalidChars: true },
      { type: 'text', data: 'כדי להשתמש בסיכום נושאים, אנא היכנסו לאתר ההרשמה, או הקישו כוכבית ולאחר מכן 9 ואז 3 להזנת מפתח דרך הטלפון', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  // הערה קריטית (תוקן): בעבר נשלחה כאן הודעת "מכינים עבורכם סיכום, אנא
  // המתינו" באמצעות id_list_message *ללא* prependToNextAction. מכיוון
  // ש-id_list_message הוא directive סופי שמסיים את תור ה-HTTP הנוכחי לגמרי
  // (זורק ExitError), הקריאה הזו החזירה מיד תשובה לימות ו*סיימה את הפנייה
  // הנוכחית לגמרי* - כל מה שאחריה (שליפת שאר עמודי הנושא, הקריאה בפועל
  // ל-Gemini, והקראת הסיכום עצמו) פשוט לא הרוויח אף תור HTTP להתרחש בו,
  // ולכן מעולם לא נשמע בפועל. בשיחה הבאה של ימות (הבקשה הבאה) היה מתחיל
  // תהליך חדש לגמרי מהתפריט הראשי - מה שנשמע כאילו המערכת "אומרת שהיא
  // מכינה סיכום ואז זורקת בחזרה לתפריט הראשי". התיקון: איסוף הנתונים
  // והקריאה ל-Gemini קורים כאן *בלי* לשלוח הודעת ביניים חוצצת - כל התהליך
  // (כולל ה-HTTP request ל-Gemini) מתרחש בתוך אותו תור HTTP יחיד מול ימות,
  // וההודעה היחידה שנשלחת בפועל היא תוצאת הסיכום עצמו בסוף הפונקציה.
  // הזמן שלוקח לטעון את העמודים ולקרוא ל-Gemini עלול ליצור שקט קצר בקו
  // עד לתשובה - זה צפוי ותקין (maxDuration=25 שניות מוגדר בvercel.json).

  const topicTitle = firstPageData?.title || '';
  const pageCount = Math.min(firstPageData?.pagination?.pageCount || 1, MAX_SUMMARY_PAGES);
  const allPosts = [];
  if (Array.isArray(firstPageData?.posts)) allPosts.push(...firstPageData.posts);

  for (let p = 2; p <= pageCount; p++) {
    try {
      const pageData = await fetchTopic(tid, slugParam, p);
      if (Array.isArray(pageData?.posts)) allPosts.push(...pageData.posts);
    } catch (err) {
      console.error(`[aiSummaryFlow] שגיאה בשליפת עמוד ${p} של הנושא`, err.message);
      break;
    }
  }

  const postsText = allPosts
    .map((post) => stripHtmlForSummary(post.content))
    .filter(Boolean)
    .join('\n\n');

  if (!postsText.trim()) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצא תוכן טקסטואלי בנושא זה לסיכום', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  let summary;
  try {
    summary = await summarizeTopic(keys, topicTitle, postsText);
  } catch (err) {
    console.error('[aiSummaryFlow] שגיאה בהפקת סיכום', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא הצלחנו להפיק סיכום כרגע, יתכן שהמפתח אינו תקין או שחרגתם מהמכסה. אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  return call.id_list_message([
    { type: 'text', data: 'להלן סיכום הנושא', removeInvalidChars: true },
    { type: 'text', data: sanitizeForSpeech(summary) || 'הסיכום התקבל ריק', removeInvalidChars: true }
  ], { prependToNextAction: true });
}

/* ---------- אשכול ---------- */

async function topicFlow(call, tid, slugParam, page, startIdx) {
  let idx = startIdx || 0;

  let data;
  try {
    data = await fetchTopic(tid, slugParam, page);
  } catch (err) {
    console.error('[topicFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את האשכול, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const posts = data.posts || [];
  if (posts.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצאו הודעות באשכול זה', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const pageCount = data.pagination?.pageCount || 1;

  while (idx >= 0 && idx < posts.length) {
    const messages = [
      ...buildPostMessages(posts[idx], idx, posts.length),
      topicNavHintMessage()
    ];

    // empty_val='' (ולא '9'): שתיקה חוזרת על ההודעה הנוכחית ולא מקדמת
    // אוטומטית להודעה הבאה - כדי שדבר לא "יזוז מעצמו" בלי הקשה (ר' תלונת
    // המשתמש "עובר בלי קשר למה שלחצתי או לא לחצתי").
    const key = await call.read(messages, 'tap', { ...MENU_READ_OPTS, max_digits: 2, allow_empty: true, empty_val: '' });

    if (key === '') { continue; } // שתיקה - חוזר על ההודעה הנוכחית

    if (key === '9') {
      if (idx + 1 < posts.length) { idx++; continue; }
      if (page < pageCount) return topicFlow(call, tid, slugParam, page + 1, 0);
      // סוף האשכול - מסך ניווט ייעודי עם מעבר נוח לנושא הבא/הקודם ברשימה.
      for (;;) {
        const endKey = await call.read([
          { type: 'text', data: 'הגעתם לסוף האשכול', removeInvalidChars: true },
          { type: 'text', data: 'לנושא הבא הקישו 9, לנושא הקודם הקישו 7, לחזרה לרשימה הקישו 0, לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
        ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });
        if (endKey === '9') throw new NextTopic();
        if (endKey === '7') throw new PrevTopic();
        if (endKey === '0') throw new GoBack();
        if (endKey === '*') throw new GoToMainMenu();
        // הקשה אחרת - חוזר על מסך הסיום.
      }
    }
    if (key === '7') {
      if (idx > 0) { idx--; continue; }
      if (page > 1) return topicFlow(call, tid, slugParam, page - 1, 0);
      continue; // כבר בהודעה הראשונה בעמוד הראשון
    }
    // מקש 8: סיכום הנושא כולו בבינה מלאכותית (ר' aiSummaryFlow ותיעוד בחירת
    // המקש שם). נבדק *לפני* דילוג הספרות למטה, כדי ש-8 תמיד תפעיל סיכום
    // ולא תדלג להודעה מספר 8. לאחר הסיכום נשארים באותה הודעה נוכחית (continue).
    if (key === '8') {
      await aiSummaryFlow(call, tid, slugParam, data);
      continue;
    }
    // מקש 0 = חזרה רמה אחת אחורה (לרשימה שממנה נכנסנו לנושא) ולא קפיצה
    // לקטגוריות/לתפריט הראשי - כך "נושא מעניין" לא זורק אותך החוצה.
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();

    // ניווט לפי ספרות: הקשה של מספר עובר ישירות להודעה המבוקשת באשכול הנוכחי
    const target = parseInt(key, 10);
    if (!isNaN(target) && target >= 1 && target <= posts.length) {
      idx = target - 1;
      continue;
    }
    // תיקון ניווט (5ה): הקשה לא מזוהה חוזרת על ההודעה הנוכחית (re-prompt).
    continue;
  }
}

/* ---------- עזרה ---------- */

async function helpFlow(call) {
  await call.id_list_message([
    { type: 'text', data: 'מדריך ניווט מהיר', removeInvalidChars: true },
    { type: 'text', data: 'בכל שלב, הקישו 9 למעבר להודעה או פריט הבא', removeInvalidChars: true },
    { type: 'text', data: 'הקישו 7 לחזרה להודעה או לפריט הקודם', removeInvalidChars: true },
    { type: 'text', data: 'הקישו 0 לחזרה רמה אחת אחורה - מנושא חזרה לרשימה, ומרשימה חזרה לתפריט', removeInvalidChars: true },
    { type: 'text', data: 'הקישו כוכבית בכל עת לחזרה ישירה לתפריט הראשי', removeInvalidChars: true },
    { type: 'text', data: 'בסוף אשכול, הקישו 9 למעבר לנושא הבא ברשימה, או 7 לנושא הקודם', removeInvalidChars: true },
    { type: 'text', data: 'בתוך אשכול, ניתן להקיש את מספר ההודעה כדי לדלג ישירות אליה', removeInvalidChars: true },
    { type: 'text', data: 'בתוך אשכול, הקישו 8 לקבלת סיכום הנושא בבינה מלאכותית', removeInvalidChars: true },
    { type: 'text', data: 'בשלוחת ההתראות, הקישו 1 על התראה כדי להיכנס לנושא שעליו היא', removeInvalidChars: true },
    { type: 'text', data: 'בתפריט ההגדרות, הקישו 2 להזנת שם משתמש וסיסמא לפורום דרך הטלפון', removeInvalidChars: true },
    { type: 'text', data: 'לצ\'אטים אישיים בתפריט הראשי הקישו 6 - עיון ומענה בהקלטה מתומללת או בהקלדת טקסט', removeInvalidChars: true }
  ], { prependToNextAction: true });
}


/* ---------- שלוחה 8: מערכת משתמשים מלאה ----------
 * כוללת: חיפוש משתמשים, רשימות מוכנות (מוניטין/מחוברים/פרסום/חדשים),
 * צפייה בפרופיל, ושמיעת פעילות (פוסטים/נושאים/קבוצות/עוקבים). */

/** תפריט ראשי של מערכת המשתמשים. */
async function usersMainFlow(call) {
  for (;;) {
    const choice = await call.read([
      { type: 'text', data: 'תפריט משתמשים', removeInvalidChars: true },
      { type: 'text', data: 'לחיפוש משתמש הקישו 1', removeInvalidChars: true },
      { type: 'text', data: 'למשתמשים בעלי המוניטין הגבוה ביותר הקישו 2', removeInvalidChars: true },
      { type: 'text', data: 'למשתמשים מחוברים כרגע הקישו 3', removeInvalidChars: true },
      { type: 'text', data: 'למשתמשים שמפרסמים הכי הרבה הקישו 4', removeInvalidChars: true },
      { type: 'text', data: 'למשתמשים שהצטרפו לאחרונה הקישו 5', removeInvalidChars: true },
      { type: 'text', data: 'לחזרה לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1 });

    try {
      switch (choice) {
        case '1': await userSearchFlow(call); break;
        case '2': await userListFlow(call, 'sort-reputation', 'בעלי המוניטין הגבוה ביותר'); break;
        case '3': await userListFlow(call, 'online', 'מחוברים כרגע'); break;
        case '4': await userListFlow(call, 'sort-posts', 'שמפרסמים הכי הרבה'); break;
        case '5': await userListFlow(call, 'sort-joindate', 'שהצטרפו לאחרונה'); break;
        case '0': throw new GoBack();
        case '*': throw new GoToMainMenu();
        default: break;
      }
    } catch (err) {
      if (err instanceof GoBack) continue;
      throw err;
    }
  }
}

/** חיפוש משתמשים באמצעות זיהוי דיבור (הקלטה+תמלול). */
async function userSearchFlow(call) {
  // שימוש במנגנון ההקלטה+תמלול הקיים לחיפוש
  try {
    await ensureRecordingFolder();
  } catch (err) {
    console.error('[userSearchFlow] שגיאה בוידוא תיקיית הקלטות', err.message);
    return call.id_list_message([
      { type: 'text', data: 'שירות החיפוש הקולי אינו זמין כרגע, אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const recordResult = await call.read([
    { type: 'text', data: 'חיפוש משתמשים', removeInvalidChars: true },
    { type: 'text', data: 'אנא אמרו את שם המשתמש שתרצו לחפש לאחר הצליל, ובסיום הקישו סולמית', removeInvalidChars: true }
  ], 'record', {
    path: VOICE_SEARCH_RECORD_PATH,
    no_confirm_menu: true,
    min_length: 1,
    max_length: 10
  });

  let queryText;
  try {
    if (!recordResult || typeof recordResult !== 'string') {
      throw new Error(`call.read('record') לא החזיר נתיב קובץ תקין`);
    }
    const normalizedRelativePath = recordResult.replace(/\/{2,}/g, '/').replace(/^\/+/, '');
    const recordingPath = `ivr2:/${normalizedRelativePath}`;
    const wavBuffer = await downloadRecording(recordingPath);
    queryText = await transcribeRecording(wavBuffer);
  } catch (err) {
    console.error('[userSearchFlow] שגיאת תמלול', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן היה לתמלל את ההקלטה כרגע, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  if (!queryText) {
    return call.id_list_message([
      { type: 'text', data: 'לא זוהה דיבור בהקלטה, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  let data;
  try {
    data = await fetchUserSearch(queryText);
  } catch (err) {
    console.error('[userSearchFlow] שגיאת חיפוש', err.message);
    return call.id_list_message([
      { type: 'text', data: 'החיפוש נכשל כרגע, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const users = data?.users || [];
  if (users.length === 0) {
    return call.id_list_message([
      { type: 'text', data: `לא נמצאו משתמשים עבור: ${sanitizeForSpeech(queryText)}`, removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  await call.id_list_message([
    { type: 'text', data: `נמצאו ${users.length} משתמשים עבור: ${sanitizeForSpeech(queryText)}`, removeInvalidChars: true }
  ], { prependToNextAction: true });

  await browseUserList(call, users);
}

/** רשימת משתמשים לפי קטגוריה. */
async function userListFlow(call, section, label) {
  let data;
  try {
    data = await fetchUserList(section, 1);
  } catch (err) {
    console.error('[userListFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את רשימת המשתמשים, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const users = data?.users || [];
  if (users.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצאו משתמשים ברשימה זו', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  await call.id_list_message([
    { type: 'text', data: `משתמשים ${label}`, removeInvalidChars: true }
  ], { prependToNextAction: true });

  await browseUserList(call, users);
}

/** ניווט ברשימת משתמשים - מאפשר בחירת משתמש לצפייה בפרופיל. */
async function browseUserList(call, users) {
  let i = 0;
  while (i < users.length) {
    const user = users[i];
    const messages = [
      ...buildUserListItemMessages(user, i, users.length),
      { type: 'text', data: 'לפרופיל המשתמש הקישו 1', removeInvalidChars: true },
      navHintMessage()
    ];

    const key = await call.read(messages, 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });

    if (key === '1') {
      const userslug = user.userslug || user.username;
      if (userslug) {
        try {
          await userProfileFlow(call, userslug);
        } catch (err) {
          if (!(err instanceof GoBack)) throw err;
        }
      }
      continue;
    }
    if (key === '9') { i++; continue; }
    if (key === '7') { i = Math.max(0, i - 1); continue; }
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();
    continue;
  }

  // סוף הרשימה
  for (;;) {
    const endKey = await call.read([
      { type: 'text', data: 'הגעתם לסוף רשימת המשתמשים', removeInvalidChars: true },
      { type: 'text', data: 'לחזרה להתחלת הרשימה הקישו 7, לחזרה הקישו 0, לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });
    if (endKey === '7') return browseUserList(call, users);
    if (endKey === '0') throw new GoBack();
    if (endKey === '*') throw new GoToMainMenu();
  }
}

/** תפריט פרופיל משתמש - מציג פרטים ואפשרויות לשמיעת פעילות. */
async function userProfileFlow(call, userslug) {
  let userData;
  try {
    userData = await fetchUserProfile(userslug);
  } catch (err) {
    console.error('[userProfileFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את פרופיל המשתמש, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  // הקראת פרטי הפרופיל
  const profileMessages = buildUserProfileMessages(userData);
  await call.id_list_message(profileMessages, { prependToNextAction: true });

  for (;;) {
    const choice = await call.read([
      { type: 'text', data: 'תפריט פרופיל', removeInvalidChars: true },
      { type: 'text', data: 'לשמיעת הפוסטים של המשתמש הקישו 1', removeInvalidChars: true },
      { type: 'text', data: 'לשמיעת הנושאים שפתח המשתמש הקישו 2', removeInvalidChars: true },
      { type: 'text', data: 'לשמיעת הקבוצות שבהן הוא חבר הקישו 3', removeInvalidChars: true },
      { type: 'text', data: 'לשמיעת העוקבים שלו הקישו 4', removeInvalidChars: true },
      { type: 'text', data: 'לשמיעת המשתמשים שאחריהם הוא עוקב הקישו 5', removeInvalidChars: true },
      { type: 'text', data: 'לשמיעת פרטי הפרופיל שוב הקישו 6', removeInvalidChars: true },
      { type: 'text', data: 'לחזרה הקישו 0, לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1 });

    try {
      switch (choice) {
        case '1': await userPostsFlow(call, userslug); break;
        case '2': await userTopicsFlow(call, userslug); break;
        case '3': await userGroupsFlow(call, userslug); break;
        case '4': await userFollowersFlow(call, userslug); break;
        case '5': await userFollowingFlow(call, userslug); break;
        case '6':
          await call.id_list_message(buildUserProfileMessages(userData), { prependToNextAction: true });
          break;
        case '0': throw new GoBack();
        case '*': throw new GoToMainMenu();
        default: break;
      }
    } catch (err) {
      if (err instanceof GoBack) continue;
      throw err;
    }
  }
}

/** שמיעת הפוסטים של משתמש. */
async function userPostsFlow(call, userslug, page) {
  page = page || 1;
  let data;
  try {
    data = await fetchUserPosts(userslug, page);
  } catch (err) {
    console.error('[userPostsFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את הפוסטים של המשתמש, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const posts = data?.posts || [];
  if (posts.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצאו פוסטים למשתמש זה', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const pageCount = data?.pagination?.pageCount || 1;

  let i = 0;
  while (i < posts.length) {
    const post = posts[i];
    const topicTitle = post.topic?.title || '';
    const messages = [
      ...buildPostMessages(post, i, posts.length),
      ...(topicTitle ? [{ type: 'text', data: `בנושא: ${sanitizeForSpeech(topicTitle)}`, removeInvalidChars: true }] : []),
      { type: 'text', data: 'לכניסה לנושא הקישו 1', removeInvalidChars: true },
      navHintMessage()
    ];

    const key = await call.read(messages, 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });

    if (key === '1' && post.topic?.tid) {
      try {
        await topicFlow(call, post.topic.tid, post.topic.slug || '', 1, 0);
      } catch (err) {
        if (!(err instanceof GoBack) && !(err instanceof NextTopic) && !(err instanceof PrevTopic)) throw err;
      }
      continue;
    }
    if (key === '9') { i++; continue; }
    if (key === '7') { i = Math.max(0, i - 1); continue; }
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();
    continue;
  }

  for (;;) {
    const endKey = await call.read([
      { type: 'text', data: 'הגעתם לסוף רשימת הפוסטים', removeInvalidChars: true },
      { type: 'text', data: page < pageCount ? 'לעמוד הבא הקישו 9' : '', removeInvalidChars: true },
      { type: 'text', data: page > 1 ? 'לעמוד הקודם הקישו 7' : '', removeInvalidChars: true },
      { type: 'text', data: 'לחזרה הקישו 0, לתפריט הראשי הקישו כוכבית', removeInvalidChars: true }
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });
    if (endKey === '9' && page < pageCount) return userPostsFlow(call, userslug, page + 1);
    if (endKey === '7' && page > 1) return userPostsFlow(call, userslug, page - 1);
    if (endKey === '0') throw new GoBack();
    if (endKey === '*') throw new GoToMainMenu();
  }
}

/** שמיעת הנושאים שפתח משתמש. */
async function userTopicsFlow(call, userslug, page) {
  page = page || 1;
  let data;
  try {
    data = await fetchUserTopics(userslug, page);
  } catch (err) {
    console.error('[userTopicsFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את הנושאים של המשתמש, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const topics = data?.topics || [];
  if (topics.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצאו נושאים למשתמש זה', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const pageCount = data?.pagination?.pageCount || 1;

  await browseTopicList(call, topics, {
    onOpen: (t) => topicFlow(call, t.tid, t.slug || '', 1, 0),
    onNextPage: page < pageCount ? () => userTopicsFlow(call, userslug, page + 1) : null,
    onPrevPage: page > 1 ? () => userTopicsFlow(call, userslug, page - 1) : null,
    context: `usertopics:${userslug}:${page}`,
    itemLabel: 'נושא'
  });
}

/** שמיעת הקבוצות של משתמש. */
async function userGroupsFlow(call, userslug) {
  let data;
  try {
    data = await fetchUserGroups(userslug);
  } catch (err) {
    console.error('[userGroupsFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את הקבוצות של המשתמש, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const groups = data?.groups || [];
  if (groups.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'המשתמש אינו חבר בקבוצות', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  let i = 0;
  while (i < groups.length) {
    const group = groups[i];
    const key = await call.read([
      { type: 'text', data: `קבוצה ${i + 1} מתוך ${groups.length}`, removeInvalidChars: true },
      { type: 'text', data: sanitizeForSpeech(group.name || group.displayName || 'ללא שם'), removeInvalidChars: true },
      ...(group.description ? [{ type: 'text', data: sanitizeForSpeech(group.description), removeInvalidChars: true }] : []),
      { type: 'text', data: `${group.memberCount || 0} חברים`, removeInvalidChars: true },
      navHintMessage()
    ], 'tap', { ...MENU_READ_OPTS, max_digits: 1, allow_empty: true, empty_val: '' });

    if (key === '9') { i++; continue; }
    if (key === '7') { i = Math.max(0, i - 1); continue; }
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();
    continue;
  }

  await call.id_list_message([
    { type: 'text', data: 'הגעתם לסוף רשימת הקבוצות', removeInvalidChars: true }
  ], { prependToNextAction: true });
  throw new GoBack();
}

/** שמיעת העוקבים של משתמש. */
async function userFollowersFlow(call, userslug) {
  let data;
  try {
    data = await fetchUserFollowers(userslug);
  } catch (err) {
    console.error('[userFollowersFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את העוקבים, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const users = data?.users || [];
  if (users.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'למשתמש זה אין עוקבים', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  await call.id_list_message([
    { type: 'text', data: `עוקבים: ${users.length}`, removeInvalidChars: true }
  ], { prependToNextAction: true });

  await browseUserList(call, users);
}

/** שמיעת המשתמשים שאחריהם המשתמש עוקב. */
async function userFollowingFlow(call, userslug) {
  let data;
  try {
    data = await fetchUserFollowing(userslug);
  } catch (err) {
    console.error('[userFollowingFlow] שגיאת שליפה', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא ניתן לטעון כרגע את רשימת הנעקבים, אנא נסו שוב', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const users = data?.users || [];
  if (users.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'המשתמש לא עוקב אחרי אף משתמש', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  await call.id_list_message([
    { type: 'text', data: `עוקב אחרי: ${users.length} משתמשים`, removeInvalidChars: true }
  ], { prependToNextAction: true });

  await browseUserList(call, users);
}

/* ---------- תפריט ראשי ---------- */

router.get('/', async (call) => {
  console.log(`[MAIN/miktzav] שיחה חדשה/פעילה מ-${call.phone}, callId=${call.callId}`);

  // תיקון באג (5ד): הכרזת "יש לך X התראות חדשות" מתבצעת כאן, בכניסה
  // לתפריט הראשי - פעם אחת בתחילת השיחה, לפני שהמשתמש בוחר שלוחה - ולא
  // בתוך שלוחה 5 עצמה כמו קודם, שם ההכרזה הייתה חסרת תכלית.
  // תיקון נוסף: id_list_message הוא directive סופי לתור ה-HTTP הנוכחי -
  // אסור לקרוא ל-call.read מיד אחריו באותו תור (הדבר גרם לשתי תגובות/
  // directives באותה קריאת HTTP וללוג שגיאה מטעה). כאשר בוצעה הכרזה,
  // מסיימים את התור הנוכחי כאן; ימות תפנה שוב לראוטר בבקשת ה-HTTP הבאה,
  // ואז אין יותר התראות "חדשות" לא-מוכרזות ולכן annouceNewNotifications
  // תחזיר false והתפריט הראשי יוקרא כרגיל.
  await announceNewNotifications(call);

  for (;;) {
    try {
      const choice = await call.read([
        { type: 'text', data: 'ברוכים הבאים לפורום מקצב הקולי', removeInvalidChars: true },
        { type: 'text', data: 'להאזנה לפוסטים אחרונים הקישו 1', removeInvalidChars: true },
        { type: 'text', data: 'לנושאים אחרונים הקישו 2', removeInvalidChars: true },
        { type: 'text', data: 'לקטגוריות הקישו 3', removeInvalidChars: true },
        { type: 'text', data: 'לחיפוש קולי בפורום הקישו 4', removeInvalidChars: true },
        { type: 'text', data: 'להתראות אישיות הקישו 5', removeInvalidChars: true },
        { type: 'text', data: 'לצ\'אטים אישיים הקישו 6', removeInvalidChars: true },
        { type: 'text', data: 'לעזרה הקישו 7', removeInvalidChars: true },
        { type: 'text', data: 'למשתמשים הקישו 8', removeInvalidChars: true },
        { type: 'text', data: 'להגדרות אישיות הקישו 9', removeInvalidChars: true }
      ], 'tap', { ...MENU_READ_OPTS, max_digits: 1 });

      console.log(`[MAIN/miktzav] נבחר: ${choice}`);

      switch (choice) {
        case '1': await recentPostsFlow(call, 1); break;
        case '2': await recentTopicsFlow(call, 1); break;
        case '3': await categoriesFlow(call); break;
        case '4': await voiceSearchFlow(call); break;
        case '5': await notificationsFlow(call); break;
        case '6': await chatsFlow(call); break;
        case '7': await helpFlow(call); break;
        case '8': await usersMainFlow(call); break;
        case '9': await settingsFlow(call); break;
        // תיקון: הקשה 0 בתפריט הראשי חוזרת (מפורשות) לתפריט הראשי עצמו -
        // עקבי עם המשמעות של מקש 0 בכל תת-תפריט אחר במערכת (ר' GoToMainMenu
        // בקטגוריות, נושאים, אשכולות, התראות והגדרות).
        case '0': throw new GoToMainMenu();
        default: break; // הקשה לא מוכרת - חוזר לתפריט הראשי
      }
    } catch (err) {
      if (err instanceof GoToMainMenu || err instanceof GoBack
        || err instanceof NextTopic || err instanceof PrevTopic) continue;
      throw err;
    }
  }
});

/* ============================================================
 * 6. הרכבת אפליקציית Express וייצוא ל-Vercel
 * ============================================================ */

const app = express();
app.disable('x-powered-by');
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

app.use((req, res, next) => {
  console.log(`[MIKTZAV IN] ${req.method} ${req.originalUrl}`);
  const send = res.send.bind(res);
  res.send = (body) => {
    console.log(`[MIKTZAV OUT] ${req.originalUrl} ->`, typeof body === 'string' ? body.slice(0, 300) : body);
    return send(body);
  };
  next();
});

app.get('/health', (_req, res) => {
  res.json({ status: 'ok', forum: 'miktzav', server: SERVER_BASE, time: new Date().toISOString() });
});

app.use('/api/miktzav', router.asExpressRouter);

if (require.main === module) {
  const port = process.env.PORT || 3004;
  app.listen(port, () => console.log(`מקצב IVR פועל על פורט ${port}`));
}

// חשיפת loginAsUser/fetchUserNotifications כמאפיינים על אובייקט ה-app
// המיוצא - כדי ש-api/cron/check-notifications.js יוכל לבצע login+שליפת
// התראות עבור פורום זה בדיוק באותה לוגיקה שמשמשת את שלוחה 5, ללא כפילות קוד.
app.loginAsUser = loginAsUser;
app.fetchUserNotifications = fetchUserNotifications;

module.exports = app;
