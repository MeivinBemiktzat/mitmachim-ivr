/**
 * מערכת IVR - פורום "מתמחים טופ"
 * ================================
 * מערכת טלפונית מלאה לגלישה בפורום מתמחים טופ (mitmachim.top - מבוסס NodeBB)
 * דרך מערכת "ימות המשיח", מבוססת על ספריית yemot-router2 (מודול API הרשמי).
 *
 * ארכיטקטורה: קובץ יחיד (index.js) + package.json בלבד.
 * מיועד לפריסה כ-Serverless Function ב-Vercel.
 * דומיין: https://mitmachim-ivr.vercel.app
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
 * ו-api/userStore.js + api/register.js), 6=עזרה, 9=הגדרות אישיות (כרגע:
 * הרשמה/הסרה מצינתוקים על התראות חדשות - ר' settingsFlow/tzintukSettingsFlow
 * ו-api/tzintukSender.js + api/cron/check-notifications.js).
 * שלוחות 0/8 (חזרה למיקום אחרון, מנהל) הוסרו במלואן מהקוד, כולל שמירת מיקום
 * ב-Vercel Blob וה-cache בזיכרון.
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
  markTzintukListJoined
} = require('../../lib/userStore');
// חיבור פועל בפועל של מנגנון רשימות הצינתוק החינמיות (ר' תיעוד מפורט
// ב-api/tzintukListManager.js) - עד לתיקון הזה המודול הזה היה קיים בפרויקט
// אך לא נקרא משום מקום, ולכן tzintukListId/listJoined לא נוצרו/התעדכנו
// אף פעם, וה-cron (check-notifications.js) דילג על כל מנוי לצינתוק בלי
// לשלוח אף התראה בפועל, אף פעם.
const { getOrCreateTzintukListId, checkListJoined, resetTzintukList } = require('../../lib/tzintukListManager');
// שלוחה 9->2: הזנת שם משתמש/סיסמא מהטלפון (מקלדת רב-הקשה מובנית של ימות,
// typing_playback_mode='EnglishKeyboard' ב-call.read(mode='tap') - ר' תיעוד
// מפורט בהערות ליד credentialsEntryFlow למטה).
// שלוחה 9->3: הזנת מפתח/מפתחות AI (Gemini) מהטלפון, באותה שיטת הקלדה -
// ר' aiKeyEntryFlow למטה. תיקון קריטי: aiKeyStore.saveAiKeys היה קיים
// בפרויקט אך לא נקרא משום מקום (לא כאן ולא באתר ההרשמה) - למשתמש לא הייתה
// כל דרך בפועל להזין מפתח AI, ולכן סיכום הנושאים (מקש 8/# ב-topicFlow)
// לא היה נגיש לאף אחד. מקש # בתוך topicFlow: סיכום נושא בבינה מלאכותית
// (Gemini), לפי מפתח/מפתחות שהמשתמש הזין (ר' aiSummaryFlow למטה).
const { getAiKeys, saveAiKeys } = require('../../lib/aiKeyStore');
const { summarizeTopic } = require('../../lib/geminiSummarizer');
// שלוחה 6 (חדשה): צ'אטים אישיים - עיון בהודעות פרטיות (NodeBB Chats) ומענה
// עליהן בהקלטה+תמלול או בהקלדת טקסט. מימוש משותף לכל 5 הפורומים הנתמכים -
// ר' תיעוד מלא ב-lib/chatFlow.js (כולל אילו נתיבי API אומתו בפועל ואילו לא).
const { createChatFlow } = require('../../lib/chatFlow');

/* ============================================================
 * 1. תשתית כללית
 * ============================================================ */

const FORUM_BASE = 'https://mitmachim.top';
// זהות המערכת (system) הקבועה לפורום הזה - משמשת כל קריאה ל-userStore.js/
// tzintukListManager.js (הרשמה/הסרה/הזנת פרטים/צינתוקים), כדי שאותו מספר
// טלפון יוכל להיות משויך בנפרד לכל אחד מהפורומים הנתמכים (ר' תיעוד ב-userStore.js).
const FORUM_SYSTEM_ID = 'mitmachim';
// כתובת השרת עצמו: ב-Vercel, VERCEL_URL מכיל את הדומיין האמיתי של הפריסה
// הנוכחית (כולל פריסות preview, שיש להן דומיין ייחודי לכל פריסה) - אם לא
// נשתמש בו ונשתמש בכתובת ה-production הקבועה בלבד, קריאה עצמית לשירות
// התמלול (transcribeRecording) תיכשל בפריסות preview עם 404, כי הן רצות
// תחת דומיין אחר לגמרי. SERVER_BASE הקבוע משמש רק כברירת מחדל למקומי.
const SERVER_BASE = process.env.VERCEL_URL ? `https://${process.env.VERCEL_URL}` : 'https://mitmachim-ivr.vercel.app';
// שרת הניהול של ימות המשיח - דרכו מורידים קבצי הקלטה שנשמרו ע"י type='record'
// (ר' תיעוד ליד downloadRecording/voiceSearchFlow). לא קשור לפורום mitmachim.top.
const YEMOT_MANAGEMENT_BASE = 'https://www.call2all.co.il/ym/api';

// הגדרות HTTP client לפורום - keep-alive + timeout סביר + compression
const http = axios.create({
  baseURL: FORUM_BASE,
  timeout: 8000,
  headers: {
    'User-Agent': 'MitmachimIVR/1.0 (+https://mitmachim-ivr.vercel.app)',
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
 * ליד fetchNewestTopics). ה-session מוחזק בזיכרון התהליך (module-level state):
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

  const configRes = await http.get('/api/config', {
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
  console.log('[AUTH] התחברות משתמש שירות הצליחה');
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
      console.log('[AUTH] session פג תוקף, מתחבר מחדש');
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
 * באותו זמן על אותו תהליך Vercel (Node הוא single-threaded אך יכול לשרת
 * מספר בקשות/שיחות "בו-זמנית" ברמת event loop). לכן ה-cookie של המשתמש
 * הקצה מוחזק ומועבר כערך מקומי (משתנה רגיל בתוך הפונקציה הקוראת), לא
 * ב-module-level state כמו משתמש השירות.
 * זורק שגיאה ברורה (ולא רק סטטוס http) אם ההתחברות נכשלה - למשל סיסמא
 * שגויה שהוזנה בטופס ההרשמה, או שהחשבון נחסם/נמחק בפורום.
 * מחזיר את ה-Cookie header (string) לשימוש בקריאות הבאות מול הפורום.
 */
async function loginAsUser(username, password) {
  const configRes = await http.get('/api/config');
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

/** שולף את רשימת ההתראות (notifications) האישיות של המשתמש המחובר, לפי
 *  עוגיית ה-session שהתקבלה מ-loginAsUser. נתיב זהה למה שהדפדפן קורא לו
 *  כשמשתמש מחובר פותח את פעמון ההתראות ב-NodeBB (/api/notifications).
 *  נשלף מחדש בכל כניסה לשלוחה 5, ללא cache - כדי להקריא תמיד את המצב
 *  העדכני ביותר, בדיוק כמו שאר שלוחות העיון בפרויקט. */
async function fetchUserNotifications(userCookie) {
  return withRetry(async () => {
    const { data } = await http.get('/api/notifications', { headers: { Cookie: userCookie } });
    return data;
  }, 1);
}

/** סופר את מספר ההתראות ש*עדיין לא נקראו* (read שאינו true) - זהו המונה
 *  ה"אמיתי" שהמשתמש ביקש: התראות שלא נראו בשום מקום, לא בטלפון ולא במחשב.
 *  NodeBB מסמן כל התראה בשדה read בוליאני - התראה שנקראה בפעמון באתר/במחשב
 *  מגיעה עם read=true ולכן לא נספרת כאן. עד לתיקון הזה נספרו כל ההתראות
 *  שנוצרו מאז ההרשמה (לפי timestamp), כולל כאלה שכבר נקראו - ומכאן התלונה
 *  "אומר לי כל הזמן שיש הרבה התראות שכבר קראתי". */
function countUnread(notifications) {
  return (notifications || []).filter((n) => n && !n.read).length;
}

/** מסמן רשימת התראות (לפי מזהי nid) כ"נקראו" בפורום עצמו - best-effort.
 *  כך שהתראה שהמשתמש *שמע בטלפון* נחשבת מעתה כנקראה בדיוק כמו התראה
 *  שנקראה בפעמון באתר/במחשב, ולא תיספר עוד כ"לא נקראה" (ר' בקשת המשתמש).
 *  משתמש ב-Write API של NodeBB (PUT /api/v3/notifications/read) עם עוגיית
 *  המשתמש + csrf token הנשלף מ-/api/config תחת אותה עוגייה. כל שגיאה נלכדת
 *  ומתועדת בלבד - לעולם לא חוסמת את הקראת ההתראות עצמה. */
async function markNotificationsRead(userCookie, nids) {
  const list = (nids || []).filter((n) => n != null);
  if (list.length === 0) return;
  try {
    const configRes = await http.get('/api/config', { headers: { Cookie: userCookie } });
    const csrfToken = configRes.data?.csrf_token;
    if (!csrfToken) return;
    await http.put('/api/v3/notifications/read', { nids: list }, {
      headers: { Cookie: userCookie, 'x-csrf-token': csrfToken, 'Content-Type': 'application/json' },
      timeout: 8000,
      validateStatus: (s) => s < 500
    });
  } catch (err) {
    console.error('[markNotificationsRead] סימון התראות כנקראו נכשל (best-effort)', err.message);
  }
}

/** מנתח את יעד ההתראה (הנושא/הפוסט שעליו היא) מתוך שדות NodeBB האפשריים:
 *  tid ישיר, או path בפורמט "/topic/<tid>/<slug>/<index>". מאפשר למשתמש
 *  "להיכנס" לנושא שעליו ההתראה - בדיוק כמו לחיצה על ההתראה בפורום באתר
 *  (ר' בקשת המשתמש). מחזיר {tid, slug, postIndex} או null אם אין יעד ניתן
 *  לפענוח (למשל התראה כללית שאינה קשורה לנושא ספציפי). */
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
 * 2. שכבת נתונים - NodeBB REST API (mitmachim.top)
 * NodeBB חושף כל דף כ-JSON על ידי הוספת api/ בתחילת הנתיב.
 * לדוגמה: mitmachim.top/recent -> mitmachim.top/api/recent
 * ============================================================ */

/** פוסטים/נושאים אחרונים בפורום (ממוין לפי זמן פעילות אחרונה/תגובה אחרונה) -
 *  נשלף מחדש בכל קריאה, ללא cache. נתיב ציבורי - אינו דורש session. */
async function fetchRecentTopics(page = 1) {
  return withRetry(async () => {
    const { data } = await http.get('/api/recent', { params: { page } });
    return data;
  }, 1);
}

/** נושאים (אשכולות) חדשים, ממוינים לפי זמן *יצירת האשכול* (topic.timestamp) ולא
 *  לפי זמן הפעילות/תגובה אחרונה - זהו הבדל מהותי מ-fetchRecentTopics/api/recent.
 *  משתמש באותם פרמטרים בדיוק כמו הכתובת הפעילה בדפדפן:
 *  https://mitmachim.top/search?in=titles&term=&matchWords=all&by=&categories=&
 *    searchChildren=false&hasTags=&replies=&repliesFilter=atleast&timeFilter=newer&
 *    timeRange=&sortBy=topic.timestamp&sortDirection=desc&showAs=topics
 *  התגובה מגיעה במבנה posts[] כאשר לכל פריט יש שדה topic מקונן (ולא רשימת topics
 *  שטוחה) - ר' parseNewestTopicsResponse.
 *  הערה קריטית: /api/search ב-NodeBB חסום לאורחים כברירת מחדל ומחזיר 401 בלי
 *  session מחובר - לכן נעשה שימוש ב-authenticatedGet (משתמש שירות, ר' תיעוד
 *  למעלה) ולא בקריאה ישירה. נשלף מחדש בכל קריאה, ללא cache. */
async function fetchNewestTopics(page = 1) {
  return withRetry(() => authenticatedGet('/api/search', {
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

/** ממיר תגובת /api/search (מבנה posts[].topic מקונן, ראה תיעוד ליד fetchNewestTopics)
 *  לרשימת אובייקטי topic שטוחה, כדי שנוכל להשתמש באותם buildTopicHeaderMessages
 *  ו-browseTopicList כמו בשאר שלוחות עיון האשכולות. הערה קריטית: לאובייקט ה-topic
 *  המקונן בתגובת החיפוש אין שדה user משלו (זה שדה של ה-post המכיל), לכן יש להעתיק
 *  את user מה-post האב אל האובייקט השטוח - אחרת ההקראה תציג תמיד "אנונימי". */
function parseNewestTopicsResponse(data) {
  const posts = data.posts || data.topics || [];
  return posts
    .map((p) => {
      // הערה קריטית: גם post וגם topic נושאים שדה tid - אי אפשר להבדיל ביניהם
      // לפי tid בלבד! ההבדל האמיתי: ל-topic שטוח יש title (או titleRaw), בעוד
      // של-post יש content. זה מה שגרם לבאג "ללא כותרת" - post גולמי (בלי title)
      // עבר כאילו הוא כבר topic שטוח, ואז buildTopicHeaderMessages לא מצא title.
      if (p.title || p.titleRaw) return p; // כבר במבנה topic שטוח
      if (!p.topic) return null;
      return { ...p.topic, user: p.topic.user || p.user };
    })
    .filter(Boolean);
}

/** חיפוש חופשי בפורום לפי טקסט (term) - משמש בשלוחה 4 (חיפוש קולי) עם הטקסט
 *  שתומלל מההקלטה. משתמש באותו נתיב /api/search כמו fetchNewestTopics, אך עם
 *  term אמיתי במקום ריק, וממוין לפי רלוונטיות (ברירת מחדל של NodeBB) ולא לפי
 *  timestamp. אותה הערה קריטית לגבי session חלה גם כאן - ר' fetchNewestTopics.
 *  נשלף מחדש בכל קריאה, ללא cache. */
async function fetchSearchResults(term, page = 1) {
  return withRetry(() => authenticatedGet('/api/search', {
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

/** רשימת כל הקטגוריות בפורום, כולל תתי-קטגוריות (NodeBB מחזיר עץ עם children) -
 *  נשלף מחדש בכל קריאה, ללא cache. */
async function fetchCategories() {
  return withRetry(async () => {
    const { data } = await http.get('/api/categories');
    return data;
  }, 1);
}

/** משטח עץ קטגוריות (עם children מקוננים) לרשימה שטוחה אחת, לשימוש בתפריט הקולי.
 *  כל קטגוריה מקבלת prefix חזותי לפי עומק ה-nesting שלה (למשל "  ↳ ") כדי
 *  שיהיה ברור בהקראה שמדובר בתת-קטגוריה. */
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

/** נושאים (אשכולות) בתוך קטגוריה מסוימת. הערה קריטית: ב-NodeBB שדה slug של קטגוריה
 *  מגיע כבר בפורמט המלא "cid/טקסט-סלאג" (למשל "25/sub1") - אסור להוסיף cid בנפרד
 *  לפני ה-slug, אחרת מתקבל נתיב כפול ו-404 (בדיוק מה שקרה קודם). */
async function fetchCategoryTopics(cid, slug, page = 1) {
  return withRetry(async () => {
    const path = slug ? `/api/category/${slug}` : `/api/category/${cid}`;
    const { data } = await http.get(path, { params: { page } });
    return data;
  }, 1);
}

/** תוכן אשכול (topic) שלם, כולל כל ההודעות (posts). הערה: ב-NodeBB slug של נושא
 *  מגיע כבר בפורמט המלא "tid/טקסט-סלאג" - לא להוסיף tid בנפרד לפני ה-slug.
 *  נשלף מחדש בכל קריאה, ללא cache. */
async function fetchTopic(tid, slug, page = 1) {
  return withRetry(async () => {
    const path = slug ? `/api/topic/${slug}` : `/api/topic/${tid}`;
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
 * ============================================================
 * נקודת אמת חשובה (מתועדת בקוד yemot-router2 עצמו): קריאה עם mode='record'
 * *לא* מחזירה את בייטי האודיו ל-webhook שלנו - value שמוחזר הוא רק מספר/
 * מזהה קובץ. קובץ ה-wav עצמו נשמר בשרתי ימות בנתיב שהוגדר (path/file_name),
 * ויש להוריד אותו בנפרד דרך Management API של ימות (טוקן נפרד, לא קשור
 * לפרטי ההתחברות של הפורום). ר' גם .env.example (YEMOT_MANAGEMENT_TOKEN).
 */

/** מוריד את קובץ ה-wav שנשמר בתת-שלוחת ההקלטה (path בפורמט ivr2:/... של
 *  Management API - ר' VOICE_SEARCH_MGMT_PATH ב-voiceSearchFlow). מחזיר
 *  Buffer של בייטי ה-wav הגולמיים. הערה: לפי תיעוד DownloadFile הרשמי של
 *  ימות, אם הקובץ לא קיים בנתיב המדויק - השרת מחזיר 404 (לא שגיאת JSON) -
 *  לכן שגיאת 404 כאן פירושה כמעט תמיד שהנתיב/שם הקובץ לא תואם למה שימות
 *  שמרה בפועל (ולא בעיית רשת/הרשאות). */
// מס' ניסיונות/השהיה בין ניסיונות בהורדת ההקלטה. שני בעיות אמיתיות שנצפו
// בפועל חוברו כאן לפתרון אחד:
//  1) race זמני בין סיום call.read('record') לבין שהקובץ אכן נכתב בפועל
//     בשרתי הקבצים של ימות (הבקשה הראשונה ל-DownloadFile חוזרת 404 אף
//     שההקלטה כן נשמרה שבריר שנייה אחר כך) - נפתר ע"י ניסיונות חוזרים.
//  2) קאשינג בצד שרתי ימות/CDN לפי הנתיב: DownloadFile מחזיר תוכן ישן
//     (מטמון) ולא את התוכן העדכני שנכתב זה עתה על גבי אותו path+file_name
//     קבוע - נצפה בפועל כ"מוצא כל פעם את ההקלטה הקודמת ולא את החדשה". זו
//     לא שגיאת HTTP (200 עם תוכן ישן), כך שניסיון חוזר על אותו נתיב בלבד
//     לא פותר אותה - הפתרון האמין היחיד הוא לעולם לא לחזור על אותו path+
//     file_name בין שיחות: כעת לא מציינים file_name כלל ב-voiceSearchFlow -
//     ימות עצמה ממספרת כל הקלטה חדשה אוטומטית (מספר גבוה ביותר בשלוחה + 1),
//     כך שאין יותר path+file_name קבוע שחוזר על עצמו בין שיחות ושיכול "לשבור" שמפתחו הוא הנתיב עצמו.
//     פרמטר ה-cache-busting (_cb) כאן הוא הגנה נוספת בלבד, למקרה שהמטמון
//     מפתח גם לפי query string.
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
    throw new Error(`קובץ ההקלטה לא נמצא בנתיב ${recordingPath} לאחר ${DOWNLOAD_RECORDING_RETRIES + 1} ניסיונות - יתכן שההקלטה לא נשמרה או ששם הקובץ שונה`);
  }
  throw lastErr;
}

/** שולח את בייטי ה-wav לפונקציית התמלול (Python, api/transcribe.py) ומחזיר
 *  את הטקסט המתומלל. ריפוד השקט לפני/אחרי (כדי שהתמלול לא "יבלע" חצאי מילים
 *  בתחילת/סוף ההקלטה) מתבצע בצד הפייתון על קובץ ה-wav שהתקבל, לא בצד ימות -
 *  אין אפשרות ב-type='record' של ימות להוסיף שקט לתוך ההקלטה עצמה.
 *
 *  הערה קריטית לגבי 401 שהתקבל בפועל: אומת ש-api/transcribe.py עצמו אינו
 *  בודק שום טוקן/הרשאה כלל, ובכל שגיאה מחזיר קוד 500 (לא 401) - כלומר קוד
 *  401 לא יכול לבוא מהקוד של הפייתון עצמו. הסיבה הסבירה ביותר: הגנת
 *  "Deployment Protection" ברמת הפלטפורמה של Vercel (Password/SSO/Standard
 *  Protection) שחוסמת את הבקשה עוד לפני שהיא מגיעה לקוד - כי זו קריאת שר��-אל-
 *  עצמו (מ-index.js אל api/transcribe) ולה אין session דפדפן/הרשאה כמו לגולש
 *  רגיל. אם מוגדרת הגנה כזו על הפרויקט ב-Vercel, יש להנפיק Protection Bypass
 *  Secret (בהגדרות הפרויקט ב-Vercel: Settings -> Deployment Protection ->
 *  Protection Bypass for Automation) ולהגדירו במשתנה הסביבה
 *  VERCEL_PROTECTION_BYPASS_SECRET - הקוד להלן ישלח אותו אוטומטית ככותרת אם
 *  הוגדר, ולא ישנה התנהגות כלל אם לא (100% תואם לאחור). */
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
    .replace(/<[^>]*>/g, ' ')                 // הסרת תגי HTML
    .replace(/https?:\/\/\S+/g, 'קישור')       // החלפת קישורים במילה "קישור"
    .replace(/@[\w.\-א-ת]+/g, '')             // הסרת תיוגי משתמשים (@שם)
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, 'ו')
    .replace(/[#*_`~^]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // הגבלת אורך למניעת הודעות ארוכות מדי (מגבלת מנוע ההקראה של ימות)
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

/** בונה מערך messages להקראת כותרת פוסט/נושא כולל מטא-דאטה (מחבר, תאריך, תגובות). */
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

/** מביא את ההודעה האחרונה האמיתית באשכול (topic), ישירות מ-API של הנושא -
 *  ולא מהשדה topic.teaser. הערה קריטית שהתגלתה בפועל: topic.teaser ב-NodeBB
 *  תלוי לגמרי בהגדרת ACP בפורום עצמו ("Teaser post: First" או "Last") - זו
 *  הגדרה בצד השרת של הפורום שאין לנו שליטה עליה, ובפועל התברר שבפורום הזה
 *  היא מוגדרת ל-First (מציגה את הפוסט הראשון, לא האחרון). לכן, כדי להבטיח
 *  שרלוחה 1 תמיד תשמיע את הפוסט *האחרון* בפועל (ללא תלות בהגדרות הפורום),
 *  יש להביא את עמוד ההודעות האחרון של הנושא ולקחת ממנו את ההודעה האחרונה -
 *  באותה שיטה בדיוק ש-topicFlow כבר משתמשת בה לניווט בין עמודים (pageCount).
 *  עלות: קריאת API נוספת אחת per topic ברשימה - מקובל לפי בקשת המשתמש. */
async function fetchLastPost(tid, slug, postcount) {
  // הערה קריטית (תוקן): לא ניתן לנחש את מספר העמוד האחרון לפי postcount בלבד -
  // topic.postcount שמגיע מרשימות (recent/search) לעיתים undefined או לא מדויק,
  // מה שגרם ל-estimatedLastPage לצאת תמיד 1 (Math.ceil((undefined||1)/20)=1) -
  // כלומר בפועל תמיד הובא עמוד 1, ולכן הוקרא הפוסט הראשון במקום האחרון (הבאג
  // שדווח בפועל). הפתרון: קודם מביאים עמוד 1 ושואבים משם את pagination.pageCount
  // *האמיתי* שמחזיר ה-API עצמו (בדיוק כמו ש-topicFlow כבר עושה), ורק אם יש
  // יותר מעמוד אחד מביאים בפועל את העמוד האחרון האמיתי.
  const firstPageData = await fetchTopic(tid, slug, 1);
  const realPageCount = firstPageData.pagination?.pageCount || 1;

  let posts = firstPageData.posts || [];
  if (realPageCount > 1) {
    const lastPageData = await fetchTopic(tid, slug, realPageCount);
    if (lastPageData.posts && lastPageData.posts.length > 0) {
      posts = lastPageData.posts;
    }
    // אם מסיבה כלשהי העמוד האחרון חזר ריק (edge case), נשארים עם posts
    // מעמוד 1 שכבר הבאנו - עדיף מהודעה חסרה לגמרי.
  }

  return posts.length > 0 ? posts[posts.length - 1] : null;
}

/** בונה מערך messages להקראת ההודעה האחרונה האמיתית של נושא (ר' fetchLastPost
 *  לעיל, ולמה זה לא topic.teaser). שונה מ-buildTopicHeaderMessages שמקריא רק
 *  את כותרת הנושא ומטא-דאטה, בלי תוכן הודעה בכלל. */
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

/** בונה מערך messages להקראת התראה אישית בודדת מ-/api/notifications.
 *  מבנה התגובה של NodeBB לכל התראה כולל בדרך כלל bodyShort (טקסט קצר
 *  מוכן להצגה, כבר מרונדר עם שם המשתמש הרלוונטי) ו/או bodyLong, וכן
 *  datetimeISO לזמן היצירה. יש התראות ללא bodyShort (תלוי בסוג
 *  ההתראה ב-NodeBB) - ולכן יש נפילה (fallback) לשרשור subject/from
 *  ידני, כדי שלעולם לא תישמע הודעה ריקה. */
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
// הנושא בבינה מלאכותית, שרלוונטי אך ורק כאן (לא בשאר רשימות הניווט, שם
// אין תוכן נושא לסכם). ר' aiSummaryFlow ותיעוד בחירת המקש בראש topicFlow.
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

/* ---------- שלוחה 1: פוסטים אחרונים (תוכן ה-teaser - ההודעה האחרונה שנכתבה) ---------- */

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

/* ---------- שלוחה 2: נושאים אחרונים - אשכולות חדשים לפי זמן *יצירת האשכול*
 * (topic.timestamp), תואם לרשימה המוצגת בכתובת:
 * https://mitmachim.top/search?in=titles&sortBy=topic.timestamp&sortDirection=desc&showAs=topics
 * שונה משלוחה 1 שמציגה פוסטים/נושאים לפי זמן פעילות/תגובה אחרונה (api/recent). ---------- */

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

  // תגובת /api/search (showAs=topics) מחזירה posts[] עם topic מקונן לכל פריט
  // (ראה תיעוד ליד fetchNewestTopics/parseNewestTopicsResponse) - ממירים לרשימת
  // topic שטוחה עם user מועתק מה-post האב, לשימוש ב-browseTopicList הרגיל.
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

/* ---------- שלוחה 5: התראות אישיות (מזוהה לפי מספר הטלפון המתקשר) ----------
 * זרימה:
 *   1. שליפת פרטי ההתחברות לפורום ששויכו למספר הטלפון של המתקשר (call.phone)
 *      מתוך Upstash Redis - הפרטים נשמרו מראש דרך אתר ההרשמה (api/register.js).
 *   2. אם לא נמצא שיוך - הודעה ברורה שמכוונת את המתקשר להירשם קודם באתר.
 *   3. התחברות לפורום *כמשתמש הזה עצמו* (loginAsUser, session נפרד לגמרי
 *      ממשתמש השירות הקבוע ששמור ב-sessionCookie המשותף - ר' תיעוד ליד
 *      loginAsUser) ושליפת רשימת ההתראות שלו (/api/notifications).
 *   4. הקראת ההתראות בדיוק באותה חוויית ניווט (9/7/0/*) כמו שאר שלוחות
 *      העיון בפרויקט (browseTopicList), באמצעות buildNotificationMessages.
 * הערה חשובה: בשונה משאר השלוחות, אין כאן "פתיחה" של פריט לתוכן נוסף -
 * ההתראה כולה מוקראת ישירות ברשימה עצמה, כי בניגוד לנושא/פוסט אין entity
 * נפרד (topic/post) לפתוח בפועל - ההתראה היא כבר התוכן המלא הרלוונטי
 * להשמעה. לכן "לפתיחה הקישו 1" מדלג פשוט להתראה הבאה (התנהגות זהה ל-9),
 * כדי לשמור על עקביות מלאה עם המבנה של browseTopicList ללא כפילות קוד. */
/* ---------- שלוחה 9: הגדרות אישיות ----------
 * תפריט קצר: 1 = הרשמה/הסרה מצינתוקים (התראות טלפוניות) על התראות חדשות
 * בשלוחה 5. דורש קודם שיוך מספר טלפון->פרטי התחברות (כמו שלוחה 5 עצמה) -
 * אם המספר לא רשום לפורום כלל, מכוונים אותו לאתר ההרשמה במקום להציג
 * תפריט הרשמה לצינתוקים חסר משמעות (אין למי לצנתק בלי number->credentials). */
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
 * typing_playback_mode='EnglishKeyboard' (מקלדת רב-הקשה: הקשות חזרות על אותו
 * מקש בתוך חלון הזמן שהוגדר ב-sec_wait בוחרות בין האותיות שעל אותו מקש,
 * ממש כמו הקלדת SMS בטלפון ישן - # מסמן תו רווח, * מוחק תו אחרון, הקשה
 * כפולה על סולמית מסיימת את ההקלטה/הקלדה). התוצאה נשמרת דרך saveUserCredentials
 * הקיים ב-userStore.js, בדיוק כמו שהיא נשמרת מהטופס באתר ההרשמה - כך ששלוחה 5
 * ו-9->1 יעבדו בדיוק באותה צורה על פרטים שהוזנו מהטלפון.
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
 * מקלדת מחשב - באותה שיטת הקלדה (typing_playback_mode='EnglishKeyboard')
 * כמו credentialsEntryFlow. נשמר דרך saveAiKeys ב-aiKeyStore.js, לפי מספר
 * הטלפון בלבד (ללא תלות בפורום/שם משתמש) - כך שמפתח שהוזן פעם אחת זמין
 * מיד למקש 8/# בתוך topicFlow בכל אחד מהפורומים הנתמכים.
 * תמיכה במספר מפתחות: המשתמש יכול להקיש כמה מפתחות ברצף, מופרדים בפסיק
 * (# הוא רווח/הפרדה לפי מקלדת ה-tap הרגילה, אך הקשת פסיק ממש - ',' - גם
 * נתמכת ע"י typing_playback_mode ומפוצלת בפועל ב-saveAiKeys, ר' תיעוד שם)
 * כדי לאפשר fallback אוטומטי אם מפתח אחד עובר את המכסה החינמית.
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

/** שלוחה 9->1: הרשמה/הסרה מצינתוקים. מציג את המצב הנוכחי ומאפשר להחליף אותו
 *  בהקשה אחת (1 = פעולה הפוכה למצב הנוכחי). ר' תיעוד מפורט ב-userStore.js
 *  (subscribeToTzintuk/unsubscribeFromTzintuk) לגבי משמעות since וההתנהגות
 *  האידמפוטנטית של הרשמה חוזרת.
 *  תיקון קריטי (ר' תיעוד ב-tzintukListManager.js): מחובר כעת בפועל למנגנון
 *  רשימות הצינתוק החינמיות - בעת הרשמה, נוצרת/מאוחזרת שלוחת ההצטרפות
 *  האישית של המשתמש (getOrCreateTzintukListId) ומוקרא לו מספר השלוחה שאליו
 *  עליו לחייג בנפרד כדי לאשר את ההצטרפות בפועל (אין דרך API לעשות זאת
 *  מרחוק). בכל כניסה למסך הזה כשהמשתמש רשום אך listJoined=false, מתבצע
 *  ניסיון "רענון" שקוף (checkListJoined) שמעדכן את הדגל אם בינתיים אישר. */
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

  // רענון שקוף של מצב ההצטרפות בפועל אם המשתמש רשום אך עדיין לא אישר -
  // best-effort: כשל בבדיקה לא חוסם את המשך התפריט (ר' תיעוד checkListJoined).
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
      // מאפס בפועל את הרשימה בצד ימות (לא רק את הדגל המקומי ב-Redis) -
      // ר' תיעוד resetTzintukList. best-effort: כשל כאן לא חוסם את ההסרה
      // עצמה, שכבר בוצעה ב-Redis דרך unsubscribeFromTzintuk למעלה.
      if (existing?.tzintukListId) {
        try { await resetTzintukList(existing.tzintukListId); }
        catch (err) { console.error('[tzintukSettingsFlow] שגיאה באיפוס רשימת צינתוק', err.message); }
      }
      await call.id_list_message([
        { type: 'text', data: 'הוסרתם בהצלחה מצינתוקים על התראות חדשות', removeInvalidChars: true }
      ], { prependToNextAction: true });
    } else {
      await subscribeToTzintuk(call.phone, FORUM_SYSTEM_ID);
      // יצירת/איחזור שלוחת ההצטרפות האישית ומספרה - ר' תיעוד מפורט
      // ב-tzintukListManager.js (getOrCreateTzintukListId/ensureTzintukExtension)
      // להסבר המלא מדוע אין דרך להצטרף אוטומטית ומדוע יש לחייג בנפרד.
      let extensionNumber = null;
      try {
        const result = await getOrCreateTzintukListId(call.phone, FORUM_SYSTEM_ID, {
          getTzintukSubscription: (p, s) => getTzintukSubscription(p, s),
          setTzintukListId: (p, s, listId) => require('../../lib/userStore').setTzintukListId(p, s, listId)
        });
        extensionNumber = result?.extensionNumber || null;
      } catch (err) {
        console.error('[tzintukSettingsFlow] שגיאה ביצירת שלוחת הצטרפות לצינתוק', err.message);
      }

      const messages = [
        { type: 'text', data: 'נרשמתם בהצלחה לצינתוקים על התראות חדשות', removeInvalidChars: true }
      ];
      if (extensionNumber) {
        messages.push({ type: 'text', data: `כדי לאשר ��ת ההרשמה בפועל, יש לחייג בנפרד למספר השלוחה ${extensionNumber} ולהקיש 1`, removeInvalidChars: true });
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
 * כלומר אחרי שהמשתמש כבר היה שם - חסרת תכלית, כי המשתמש כבר בחר להיכנס.
 * המיקום הנכון הוא בתפריט הראשי, כדי להנחות אותו *להיכנס* לשלוחה 5.
 * רצה פעם אחת בלבד בתחילת השיחה (מחוץ ל-for(;;) בתפריט הראשי) ולא בכל
 * חזרה ללולאה, כדי לא לחזור על ההכרזה בכל GoToMainMenu. best-effort: כל
 * שגיאה (רשת/התחברות) נלכדת ומתעלמת - אף פעם לא חוסמת את המשך השיחה.
 *
 * תיקון באג (הכרזה ואז ניתוק/חזרה לתפריט): בעבר ה-id_list_message כאן
 * נשלח *ללא* prependToNextAction, כלומר היה directive סופי שמסיים את תור
 * ה-HTTP הנוכחי לגמרי - ימות היה משמיע את ההכרזה ואז מחכה לבקשת HTTP
 * הבאה, בלי שהתפריט הראשי (call.read) ��פעם הוצג באותו תור. בפועל זה
 * נשמע/התנהג כאילו המערכת "אומרת את ההכרזה וחוזרת לתפריט הראשי" (כי
 * בקריאה הבאה שוב מגיעים לראוטר הזה מההתחלה). התיקון: משתמשים ב-
 * prependToNextAction: true, כך שההכרזה רק "נדחפת" לפני ה-directive הבא
 * (תפריט הראשי) באותו תור HTTP, בלי לזרוק ExitError ובלי לסיים את התור.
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
    // כל התראה שנוצרה מאז ההרשמה לפי timestamp. כך המונה משקף בדיוק את מה
    // שהמשתמש עדיין לא ראה בשום מקום (לא בטלפון ולא במחשב/בפעמון באתר),
    // ולא "צובר" התראות ישנות שכבר נקראו (ר' בקשת המשתמש).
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

/* ---------- שלוחה 4: חיפוש קולי - הקלטה -> תמלול -> חיפוש בפורום ---------- */

// תיקיית יעד קבועה לשמירת הקלטות החיפוש, כתת-שלוחה של השלוחה הראשית.
// ensureRecordingFolder דואגת שהיא תיווצר אוטומטית כ-type=playfile (השלוחה
// שמיועדת להחזיק קבצים להשמעה/הקלטה) אם עוד אינה קיימת - ר' תיעוד
// UpdateExtension: "במידה והשלוחה לא קיימת, תיווצר".
//
// הערה קריטית (תוקן): בניסיון קודם הוחלף מספר השלוחה הממוספר (8) בשם תיקייה
// אנגלי חופשי ("VoiceSearchRecordings"), בהשראת פרויקט ייחוס אחר. זה היה שגוי
// ולכן ההקלטה לא נשמרה בכלל: תיעוד UpdateExtension הרשמי של ימות מראה
// שהפרמטר path הוא תמיד *מספר שלוחה* בעץ החיוג (למשל path=ivr2:1), ולא נתיב
// טקסטואלי חופשי - זו שלוחה מבוססת ספרות בלבד, כמו כל שלוחה אחרת בימות.
// ה-path בפרויקט הייחוס ("/ApiRecords") כנראה תלוי בהתנהגות ספציפית של
// אותה מערכת ולא ניתן להעתיק אותו כמו שהוא. חוזרים לשלוחה ממוספרת - זו
// הצורה התקינה היחידה שנתמכת בפועל בעץ השלוחות של ימות. את השם "באנגלית"
// ניתן לתת רק כתיאור (title) של השלוחה בממשק הניהול, לא כחלק מה-path עצמו.
const VOICE_SEARCH_EXTENSION_NUMBER = '8'; // מספר תת-שלוחה קבוע תחת השלוחה הראשית
const VOICE_SEARCH_EXTENSION_TITLE = 'VoiceSearchRecordings'; // שם תיאורי באנגלית - מוצג בממשק הניהול של ימות בלבד, לא חלק מהנתיב
// הערה קריטית שאומתה בפועל מלוג ימות אמיתי: ימות עצמה מצרפת '/' + file_name
// ל-path בעת השמירה. path עם '/' בסוף גורם לנתיב כפול (למשל "...//query.wav")
// - ולכן path חייב להיות בלי '/' בסוף.
const VOICE_SEARCH_RECORD_PATH = `/${VOICE_SEARCH_EXTENSION_NUMBER}`; // פורמט תקין לפי תיעוד ימות: '/' מוביל, בלי '/' בסוף
const VOICE_SEARCH_MGMT_PATH = `ivr2:/${VOICE_SEARCH_EXTENSION_NUMBER}`; // פורמט Management API

// שיחה מקליטה תמיד לאותו שם קובץ קבוע ("query"), שרתי ימות (ו/או שכבת CDN
// שלפניהם) מטמינים את הקובץ לפי הנתיב path+file_name. כתיבה מחדש על אותו
// נתיב לא בהכרח "שוברת" את המטמון הזה בצד ימות - כך שקריאת DownloadFile
// לפעמים מחזירה את בייטי ההקלטה *הקודמת* (200 תקין, לא שגיאה), למרות
// שהוקלטה הקלטה חדשה. זה נצפה בפועל: "החיפוש עובד פעם ראשונה בלבד, ומשם
// כל שיחה מוצאת/מתמללת את מה שנשמר בשיחה הקודמת".
//
// תוקן סופית לפי תיעוד רשמי של ימות (מודול API, "הגדרות עבור הקלטות",
// הערך החמישי): כאשר לא מציינים file_name כלל, ימות עצמה ממספרת את הקובץ
// אוטומטית כ"מספר הגבוה ביותר בשלוחה + 1" - כלומר כל הקלטה מקבלת מעצמה שם
// קובץ חדש וייחודי (101, 102, 103...) בלי שום צורך שלנו לנחש/לייצר שם.
// זה גם מבטל לחלוטין את מנגנון "שינוי שם לקובץ קיים" (הערך השמיני בתיעוד),
// שרלוונטי רק כאשר יש התנגשות בשם קובץ מפורש - ומכיוון שאנחנו לא קובעים
// שם קבוע יותר, אין יותר התנגשות שיכולה לגרום לרינדור מוזר/מושהה של הקובץ
// הישן, לקאש שמפתחו path+file_name קבוע, או להחזרת קובץ לא-מעודכן.
// המקור היחיד לאמת לגבי הנתיב שבו נשמר הקובץ הוא הערך שימות מחזירה בפועל
// מ-call.read (recordResult / val_2) - ר' הטיפול בו למטה.
let recordingFolderEnsured = false;

/** מוודאת שהתיקייה הייעודית לשמירת הקלטות החיפוש קיימת במערכת ימות, ואם לא -
 *  יוצרת אותה כ-type=playfile (התיקייה המיועדת להחזיק קבצים). רצה פעם אחת
 *  בלבד ��כל cold start (תהליך Vercel), לא בכל שיחה - כדי לא להעמיס בקריאות API
 *  מיותרות. משתמשת בטוקן ניהול נפרד (YEMOT_MANAGEMENT_TOKEN), לא בפרטי ��פור��ם. */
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
  // קריטי: Management API של ימות מחזיר HTTP 200 גם בכשלים לוגיים (למשל טוקן
  // ללא הרשאה לשלוחה הזו) - השגיאה מגיעה בגוף התגובה (responseStatus/message),
  // לא ב��וד HTTP. בעבר תוצאת הקריאה לא נבדקה כלל, כך שאם היצירה נכשלה בשקט -
  // recordingFolderEnsured עדיין הוסמן כ-true, וההורדה נכשלה אחר כך ב-404 בלי
  // שום אינדיקציה לגורם האמיתי. עכשיו בודקים responseStatus ומוודאים בפועל
  // (CheckIfFolderExists נוסף) שהשלוחה אכן נוצרה, לפני שמסמנים ensured=true.
  if (updateData?.responseStatus && updateData.responseStatus !== 'OK') {
    throw new Error(`יצירת תת-שלוחת ההקלטות ${VOICE_SEARCH_MGMT_PATH} נכשלה: ${updateData.message || JSON.stringify(updateData)}`);
  }
  const { data: verifyData } = await axios.get(`${YEMOT_MANAGEMENT_BASE}/CheckIfFolderExists`, {
    params: { token, path: VOICE_SEARCH_MGMT_PATH },
    timeout: 10000
  });
  if (!verifyData?.folderExists) {
    throw new Error(`תת-שלוחת ההקלטות ${VOICE_SEARCH_MGMT_PATH} עדיין לא קיימת לאחר ניסיון היצירה - ייתכן שהטוקן (YEMOT_MANAGEMENT_TOKEN) חסר הרשאה למערכת/DID של פורום זה`);
  }
  recordingFolderEnsured = true;
}

/* ---------- שלוחה 6 (צ'אטים אישיים): תשתית הקלטה/תמלול נפרדת ---------- */

// תת-שלוחה נפרדת (10) לשמירת הקלטות תגובה בצ'אט - שונה מ-VOICE_SEARCH (8)
// כדי לא להתנגש עמו (שתי תת-שלוחות "playfile" עצמאיות, ר' תיעוד
// ensureRecordingFolder/VOICE_SEARCH_* למעלה לגבי הפורמט הנדרש).
const CHAT_RECORD_EXTENSION_NUMBER = '10';
const CHAT_RECORD_EXTENSION_TITLE = 'ChatReplyRecordings';
const CHAT_RECORD_MGMT_PATH = `ivr2:/${CHAT_RECORD_EXTENSION_NUMBER}`;
let chatRecordingFolderEnsured = false;

/** מוודא/יוצר את תת-שלוחת ההקלטות הייעודית לתגובות צ'אט - מקביל ל-
 *  ensureRecordingFolder הקיים, אך עם דגל/נתיב/כותרת נפרדים (תת-שלוחה 10
 *  במקום 8) כדי שהקלטות חיפוש קולי והקלטות תגובת צ'אט לא ישתפו נתיב. */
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

/** shim: מקבל את הערך הגולמי שהוחזר מ-call.read(mode='record') (הנתיב
 *  האמיתי שימות שמרה את קובץ ההקלטה בו), ומחזיר טקסט מתומלל - באותה
 *  לוגיקת נרמול+הורדה+תמלול המשמשת את voiceSearchFlow (ר' ההערה הקריטית
 *  שם לגבי נרמול '//' כפול והמרה לפורמט ivr2:). מועבר ל-chatFlow.js
 *  כפונקציית transcribeViaRecording. */
async function transcribeViaRecording(recordResult) {
  if (!recordResult || typeof recordResult !== 'string') {
    throw new Error(`call.read('record') לא החזיר נתיב קובץ תקין (קיבלנו: ${JSON.stringify(recordResult)})`);
  }
  const normalizedRelativePath = recordResult.replace(/\/{2,}/g, '/').replace(/^\/+/, '');
  const recordingPath = `ivr2:/${normalizedRelativePath}`;
  const wavBuffer = await downloadRecording(recordingPath);
  return transcribeRecording(wavBuffer);
}

// יצירת מודול שלוחת הצ'אטים האישיים (שלוחה 6) - ר' תיעוד מלא ב-lib/chatFlow.js.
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
  // שלב 0: לוודא שתת-שלוחת ההקלטות קיימת (יוצרת אוטומטית אם לא, ר' תיעוד
  // ensureRecordingFolder). אם זה נכשל (למשל טוקן שגוי), עדיף להיכשל כאן
  // בבירור מאשר לקבל 404 מבלבל בהמשך בשלב ההורדה.
  try {
    await ensureRecordingFolder();
  } catch (err) {
    console.error('[voiceSearchFlow] שגיאה בוידוא תיקיית הקלטות', err.message);
    return call.id_list_message([
      { type: 'text', data: 'שירות החיפוש הקולי אינו זמין כרגע, אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  // שלב 1: הקלטת השאילתה. no_confirm_menu=true מדלג על "לאישור הקישו 2" -
  // המאזין פשוט מקליט ומקיש # ועוברים ישר לתמלול, לחוויה זורמת יותר בחיפוש.
  // בכוונה לא מציינים file_name: ימות תמספר את הקובץ אוטומטית כ"מספר גבוה
  // ביותר בשלוחה + 1" (ר' הערה למעלה) - כך שכל הקלטה מקבלת נתיב חדש וייחודי
  // משל עצמה, ולא נכנסים למנגנון "שינוי שם לקובץ קיים" או לבעיית קאש
  // אפשרית על נתיב קבוע וחוזר.
  const recordResult = await call.read([
    { type: 'text', data: 'חיפוש קולי בפורום', removeInvalidChars: true },
    { type: 'text', data: 'אנא אמרו את מה שתרצו לחפש לאחר הצליל, ובסיום הקישו סולמית', removeInvalidChars: true }
  ], 'record', {
    path: VOICE_SEARCH_RECORD_PATH,
    no_confirm_menu: true,
    min_length: 1,
    max_length: 20
  });

  // שלב 2: הורדת ההקלטה מימות ושליחתה לתמלול. הריפוד בשקט לפני/אחרי ההקלטה
  // (כדי שהתמלול לא יחתוך חצאי מילים בתחילת/סוף) מתבצע בצד הפייתון, ר' תיעוד
  // downloadRecording/transcribeRecording למעלה.
  //
  // הערה קריטית (תוקן): בעבר הנתיב נבנה כניחוש קבוע מתוך VOICE_SEARCH_MGMT_PATH
  // ו-VOICE_SEARCH_RECORD_FILENAME. בפועל התברר מלוג אמיתי של ימות ש-call.read
  // עם mode='record' מחזירה (val_2) את הנתיב *האמיתי* שבו ימות שמרה את הקובץ -
  // ובמקרה שנבדק זה היה "8//query.wav" (עם // כפול) ולא "8/query.wav" כפי
  // שהקוד ניחש, ולכן ההורדה נכשלה עם 404 (הקובץ נשמר, רק לא בנתיב שניחשנו).
  // הפתרון: להשתמש בערך שימות עצמה מחזירה כמקור האמת היחיד לנתיב ההורדה,
  // במקום לבנות אותו בניחוש - כך הקוד תמיד יתאים למקום שבו ימות שמרה בפועל,
  // גם אם ההתנהגות הפנימית של שרשור path+file_name משתנה או שונה מהמצופה.
  // recordResult תואם לפורמט היחסי (כמו val_2 הגולמי, למשל "8/query.wav" או
  // "8//query.wav") - יש לנרמל '//' ל-'/' ולהמיר לפורמט ivr2: של Management API.
  let queryText;
  try {
    if (!recordResult || typeof recordResult !== 'string') {
      throw new Error(`call.read('record') לא החזיר נתיב קובץ תקין (קיבלנו: ${JSON.stringify(recordResult)})`);
    }
    // נרמול '//' כפול ל-'/' יחיד (התופעה שנצפתה בפועל בלוג), והסרת '/' מוביל
    // אם קיים, לפני הרכבת הנתיב בפורמט ivr2: הנדרש ל-Management API.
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

  // שלב 3: חיפוש בפורום עם הטקסט שתומלל, והצגת התוצאות כמו בשאר השלוחות.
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

/** עמוד תוצאות נוסף לחיפוש קולי (עמוד 1 מטופל בתוך voiceSearchFlow עצמה,
 *  יחד עם ההקלטה/תמלול - אין טעם להקליט מחדש כדי לדפדף בין עמודי אותה שאילתה). */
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
 * זרימת עיון גנרית ברשימת נושאים: מקריאה תוכן לכל נושא ברשימה (לפי buildMessages
 * שהועבר - כותרת+מטא, או תוכן ה-teaser), ומאפשרת ניווט 9/7/0/* ובחירת נושא
 * לפי מספרו הסידורי ברשימה. חוזרת (return) כשהמסך הזה סיים - לא קופצת עם go_to_folder.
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

/**
 * האזנה לתוכן קטגוריה נתונה. קטגוריה יכולה להיות באחד משלושה מצבים:
 *   מצב 1: יש בה אשכולות ישירות בלבד -> מציגים אותם ישירות (browseTopicList).
 *   מצב 2: יש בה רק תתי-קטגוריות (אין אשכולות ישירים) -> נכנסים ישר לרשימת תתי-הקטגוריות.
 *   מצב 3: יש גם וגם -> מציגים תפריט בחירה: אשכולות בקטגוריה / תתי-קטגוריות.
 * חיפוש אשכולות בתוך תתי-קטגוריות הוא רקורסיבי דרך subcategoriesFlow/categoryFlow -
 * לעולם לא מציגים "אין אשכולות" רק בגלל שאין אשכולות ישירים כשקיימות תתי-קטגוריות.
 * הערה: תת-הקטגוריות (children) מגיעות בתגובת /api/category/:slug של NodeBB עצמה,
 * לכן אין צורך בקריאת API נוספת כדי לדעת אם יש כאלה.
 */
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

/**
 * עיון ברשימת תתי-קטגוריות של קטגוריית-אב. בחירה בתת-קטגוריה נכנסת אליה עם
 * categoryFlow הרגיל - שם הטיפול במצבים 1/2/3 חוזר על עצמו רקורסיבית באופן טבעי
 * (תת-קטגוריה יכולה בעצמה להכיל גם אשכולות וגם תתי-תתי-קטגוריות).
 */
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
 * ==========================================================================
 * בחירת המקש (8): בתוך אשכול, המקשים 9/7/0/* תפוסים לניווט, וספרות 1..N
 * תפוסות לדילוג ישיר להודעה לפי מספרה. # (סולמית) הוא מקש סיום קלט ב-tap
 * ואינו מוחזר כערך שניתן ללכוד. לכן נבחר מקש 8 - מקש בודד, זמין ונלכד
 * באמינות - כאשר המחיר היחיד הוא שלא ניתן לדלג *ישירות* להודעה מספר 8
 * (עדיין נגישה ע"י 9/7). הבדיקה של מקש 8 מתבצעת *לפני* לוגיקת דילוג
 * הספרות, כדי שיפעיל תמיד סיכום.
 *
 * טווח הסיכום: הנושא *כולו* (כל העמודים), לא רק העמוד הנוכחי - נשלפות כל
 * ההודעות מכל עמודי האשכול, מרוכזות לטקסט אחד (מנוקה מ-HTML), ונשלחות
 * ל-Gemini (ר' geminiSummarizer.js). מפתחות ה-API נשלפים לפי מספר הטלפון
 * של המתקשר (ר' aiKeyStore.js) - הוזנו מראש באתר ההרשמה. אם אין מפתח,
 * המשתמש מופנה בהודעה קולית לאתר ההרשמה במקום לקבל שגיאה.
 *
 * הגבלת עמודים (MAX_SUMMARY_PAGES): הגנה מפני אשכולות ארוכים במיוחד -
 * מסכמים עד מספר עמודים סביר כדי לא לחרוג מזמן הריצה/עלות. ה-slice הסופי
 * לאורך הטקסט מתבצע בתוך geminiSummarizer (MAX_SOURCE_CHARS).
 */
const MAX_SUMMARY_PAGES = 10;

async function aiSummaryFlow(call, tid, slugParam, firstPageData) {
  // 1. שליפת מפתחות ה-AI של המתקשר (לפי טלפון בלבד).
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

  // 2. איסוף כל הודעות הנושא מכל עמודיו (עד MAX_SUMMARY_PAGES).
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
  // עמוד ראשון כבר נשלף ע"י topicFlow - שימוש חוזר בו כדי לחסוך קריאה.
  if (Array.isArray(firstPageData?.posts)) allPosts.push(...firstPageData.posts);

  for (let p = 2; p <= pageCount; p++) {
    try {
      const pageData = await fetchTopic(tid, slugParam, p);
      if (Array.isArray(pageData?.posts)) allPosts.push(...pageData.posts);
    } catch (err) {
      console.error(`[aiSummaryFlow] שגיאה בשליפת עמוד ${p} של הנושא`, err.message);
      // ממשיכים עם מה שכן נשלף עד כה - סיכום חלקי עדיף על כישלון מלא.
      break;
    }
  }

  // 3. הרכבת טקסט מקור מנוקה מ-HTML (ללא metadata - רק תוכן ההודעות).
  const postsText = allPosts
    .map((post) => stripHtmlForSummary(post.content))
    .filter(Boolean)
    .join('\n\n');

  if (!postsText.trim()) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצא תוכן טקסטואלי בנושא זה לסיכום', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  // 4. קריאה ל-Gemini (עם fallback בין המפתחות, ר' geminiSummarizer.js).
  let summary;
  try {
    summary = await summarizeTopic(keys, topicTitle, postsText);
  } catch (err) {
    console.error('[aiSummaryFlow] שגיאה בהפקת סיכום', err.message);
    return call.id_list_message([
      { type: 'text', data: 'לא הצלחנו להפיק סיכום כרגע, יתכן שהמפתח אינו תקין או שחרגתם מהמכסה. אנא נסו שוב מאוחר יותר', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  // 5. הקראת הסיכום (sanitizeForSpeech כרשת הגנה נוספת על פלט המודל).
  return call.id_list_message([
    { type: 'text', data: 'להלן סיכום הנושא', removeInvalidChars: true },
    { type: 'text', data: sanitizeForSpeech(summary) || 'הסיכום התקבל ריק', removeInvalidChars: true }
  ], { prependToNextAction: true });
}

/* ---------- אשכול: האזנה לכל ההודעות, מעבר בין הודעה להודעה, דילוג ---------- */
/* תיקון (סדר הודעות): בכל כניסה לנושא, ההודעות מושמעות מהחדש לישן (reverse).
 * הפוסט הראשי (index=0 בעמוד 1) מדולג כאשר startFromNewest=true (ברירת מחדל),
 * כדי שלא יושמע שוב ושוב לפני ההודעות החדשות.
 * תיקון (ניווט): מקש 9 בסוף פוסט ממשיך לפוסט הבא ברשימה (ולא חוזר לתפריט הראשי). */

async function topicFlow(call, tid, slugParam, page, startIdx, reverseOrder) {
  // ברירת מחדל: סדר הפוך (חדש לישן)
  const shouldReverse = reverseOrder !== false;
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

  let posts = data.posts || [];
  if (posts.length === 0) {
    return call.id_list_message([
      { type: 'text', data: 'לא נמצאו הודעות באשכול זה', removeInvalidChars: true }
    ], { prependToNextAction: true });
  }

  const pageCount = data.pagination?.pageCount || 1;

  if (shouldReverse) {
    // סדר מהחדש לישן: מתחילים מהעמוד האחרון ומציגים הפוך
    if (page === 1 && startIdx === 0 && pageCount > 1) {
      // כניסה ראשונה - קפיצה לעמוד האחרון
      return topicFlow(call, tid, slugParam, pageCount, 0, true);
    }
    // הפיכת סדר ההודעות בעמוד הנוכחי
    posts = [...posts].reverse();
    // דילוג על הפוסט הראשי (מקורי index=0) - שנמצא עכשיו בסוף המערך ההפוך של עמוד 1
    if (page === 1 || (page === pageCount && pageCount === 1)) {
      // בעמוד 1 (או באשכול חד-עמודי) הפוסט הראשי הוא האחרון אחרי ה-reverse
      posts = posts.filter((p, i) => i < posts.length - 1 || page !== 1);
      if (page === 1 && posts.length === 0) {
        return call.id_list_message([
          { type: 'text', data: 'אין הודעות חדשות מעבר לפוסט הראשי בנושא זה', removeInvalidChars: true }
        ], { prependToNextAction: true });
      }
    }
  }

  while (idx >= 0 && idx < posts.length) {
    const messages = [
      ...buildPostMessages(posts[idx], idx, posts.length),
      topicNavHintMessage()
    ];

    const key = await call.read(messages, 'tap', { ...MENU_READ_OPTS, max_digits: 2, allow_empty: true, empty_val: '' });

    if (key === '') { continue; }

    if (key === '9') {
      if (idx + 1 < posts.length) { idx++; continue; }
      // מעבר לעמוד הבא/הקודם (בסדר הפוך: עמוד "הבא" הוא עמוד קודם מבחינת NodeBB)
      if (shouldReverse) {
        if (page > 1) return topicFlow(call, tid, slugParam, page - 1, 0, true);
      } else {
        if (page < pageCount) return topicFlow(call, tid, slugParam, page + 1, 0, false);
      }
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
      }
    }
    if (key === '7') {
      if (idx > 0) { idx--; continue; }
      if (shouldReverse) {
        if (page < pageCount) return topicFlow(call, tid, slugParam, page + 1, 0, true);
      } else {
        if (page > 1) return topicFlow(call, tid, slugParam, page - 1, 0, false);
      }
      continue;
    }
    if (key === '8') {
      await aiSummaryFlow(call, tid, slugParam, data);
      continue;
    }
    if (key === '0') throw new GoBack();
    if (key === '*') throw new GoToMainMenu();

    const target = parseInt(key, 10);
    if (!isNaN(target) && target >= 1 && target <= posts.length) {
      idx = target - 1;
      continue;
    }
    continue;
  }

  // אם הגענו לכאן - סוף טבעי של ההודעות, עוברים לנושא הבא
  throw new NextTopic();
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
    { type: 'text', data: 'לצ\'אטים אישיים בתפריט הראשי הקישו 6 - עיון ומענה בהקלטה מתומללת או בהקלדת טקסט', removeInvalidChars: true },
    { type: 'text', data: 'למשתמשים הקישו 8 בתפריט הראשי - חיפוש, פרופילים ורשימות משתמשים', removeInvalidChars: true }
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

/* ---------- תפריט ראשי - נקודת הכניסה היחידה, לולאה פנימית שלא יוצאת לשלוחות אחרות ---------- */

router.get('/', async (call) => {
  console.log(`[MAIN] שיחה חדשה/פעילה מ-${call.phone}, callId=${call.callId}`);

  // הכרזת "יש לך X התראות חדשות" - פעם אחת בלבד בתחילת השיחה, *לפני*
  // כניסה ללולאת התפריט, ולכן לא חוזרת על עצמה בכל GoToMainMenu (ר' תיעוד
  // announceNewNotifications). best-effort בלבד - לעולם לא חוסמת את התפריט.
  // תיקון באג: ההכרזה (אם יש) נדחפת (prependToNextAction) לפני ה-read של
  // תפריט הראשי הבא, באותו תור HTTP - ולכן ממשיכים תמיד ישירות ללולאת
  // התפריט, בלי return מוקדם. כך המשתמש שומע את ההכרזה ומיד אחריה את
  // תפריט הראשי עצמו, במקום להישמע כמנותקת/חוזרת לתפריט בשיחה הבאה.
  await announceNewNotifications(call);

  // לולאה אינסופית: כל בחירה בתפריט מפעילה פונקציה פנימית; GoToMainMenu מחזיר לכאן.
  // אין ולו קריאה אחת ל-call.go_to_folder בקוד הזה - הניווט כולו פנימי.
  for (;;) {
    try {
      const choice = await call.read([
        { type: 'text', data: 'ברוכים הבאים לפורום מתמחים טופ הקולי', removeInvalidChars: true },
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

      console.log(`[MAIN] נבחר: ${choice}`);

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
      // כל אותות הניווט הפנימיים מחזירים לתפריט הראשי (הרמה העליונה) -
      // GoBack/NextTopic/PrevTopic שלא נלכדו בדרך פירושם "אין לאן להמשיך",
      // ולכן חזרה לתפריט הראשי היא ההתנהגות הנכונה והבטוחה.
      if (err instanceof GoToMainMenu || err instanceof GoBack
        || err instanceof NextTopic || err instanceof PrevTopic) continue;
      throw err; // שגיאה אמיתית - תעלה ל-uncaughtErrorHandler
    }
  }
});

/* ============================================================
 * 7. הרכבת אפליקציית Express וייצוא ל-Vercel
 * ============================================================ */

const app = express();
app.disable('x-powered-by');
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

// לוג ברור לכל בקשה נכנסת מימות - חיוני לאבחון תקלות ב-Vercel Function Logs
app.use((req, res, next) => {
  console.log(`[YEMOT IN] ${req.method} ${req.originalUrl}`);
  const send = res.send.bind(res);
  res.send = (body) => {
    console.log(`[YEMOT OUT] ${req.originalUrl} ->`, typeof body === 'string' ? body.slice(0, 300) : body);
    return send(body);
  };
  next();
});

// בריאות המערכת - לבדיקה ידנית/ניטור
app.get('/health', (_req, res) => {
  res.json({ status: 'ok', server: SERVER_BASE, time: new Date().toISOString() });
});

// חיבור הראוטר של ימות - נתיב יחיד תואם ל-api_link שהוגדר בשלוחה
app.use('/api/yemot', router.asExpressRouter);

if (require.main === module) {
  const port = process.env.PORT || 3000;
  app.listen(port, () => console.log(`מתמחים IVR פועל על פורט ${port}`));
}

// חשיפת loginAsUser/fetchUserNotifications כמאפיינים על אובייקט ה-app
// המיוצא - כדי ש-api/cron/check-notifications.js יוכל לבצע login+שליפת
// התראות עבור פורום זה בדיוק באותה לוגיקה שמשמשת את שלוחה 5 (notificationsFlow),
// ללא כפילות קוד. לא משנה את ההתנהגות של app כ-handler של Express -
// זו רק הוספת שדות על האובייקט (פונקציה/אובייקט ב-JS יכול לשאת מאפיינים נוספים).
app.loginAsUser = loginAsUser;
app.fetchUserNotifications = fetchUserNotifications;

module.exports = app;
