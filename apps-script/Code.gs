/**
 * Terminology extraction: web interface.
 *
 * Runs as the person using it, so Google Drive's own permissions decide which
 * folders they can use. Submitting sends one HTTP request to an n8n webhook
 * (through Cloudflare). n8n checks it can use the folders, replies
 * "accepted" straight away, runs the job, and records the outcome in the log
 * sheet, which this page reads to show progress and result links.
 *
 * The reply can't wait for the finished glossary: Cloudflare drops requests
 * that take longer than about 100 seconds, and a job with AI review takes
 * several minutes.
 *
 * Script Properties (Project Settings → Script Properties), set once by
 * whoever manages the app:
 *   N8N_WEBHOOK_URL          production URL of the n8n Webhook node
 *   N8N_WEBHOOK_KEY          value for the X-Terminology-Key header (n8n Header Auth)
 *   CF_ACCESS_CLIENT_ID      Cloudflare Access service token ID
 *   CF_ACCESS_CLIENT_SECRET  Cloudflare Access service token secret
 *   N8N_EXTRA_HEADERS        optional JSON object of any other headers to send
 *   LANGUAGE_REQUEST_EMAIL   optional: who is emailed about new language requests
 *   WORK_FOLDER_ID, LOG_SHEET_ID, LANGUAGE_SHEET_ID   written by setup()
 *
 * People who only use the page can't read these: they can run the web app,
 * not open the project.
 */

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const APP_TITLE = 'Terminology extraction';
const LOG_SHEET_NAME = 'Jobs';

// Columns of the log sheet. n8n writes every row; matched by header name.
const HEADERS = [
  'job_id', 'status', 'submitted_at', 'submitted_by', 'client', 'source_lang',
  'file_names', 'settings_json', 'job_folder_id', 'input_folder_id', 'output_folder_id',
  'execution_id', 'started_at', 'finished_at', 'terms_returned',
  'glossary_url', 'stage1_url', 'manifest_url', 'message',
];

const MAX_FILE_MB = 25;              // per uploaded file; google.script.run payload limit
const MAX_FILES_PER_JOB = 20;
const MAX_FOLDER_SCAN = 500;         // files listed per source folder
const BROWSE_PAGE_SIZE = 100;        // folders per page in the folder browser
// TMX, XLIFF (incl. memoQ .mqxliff and compressed .mqxlz exports) and plain text.
const ALLOWED_EXTENSIONS = ['tmx', 'xml', 'xlf', 'xliff', 'mqxliff', 'mqxlz', 'txt', 'md'];
// Wildcards-only jobs: one glossary, plus TMX/XLIFF files if there are any.
const GLOSSARY_EXTENSIONS = ['xlsx', 'csv'];
const WILDCARD_EXTENSIONS = GLOSSARY_EXTENSIONS.concat(['tmx', 'xml', 'xlf', 'xliff', 'mqxliff', 'mqxlz']);
const STALE_MINUTES = 45;            // 'running' for longer than this probably stopped
const FOLDER_MIME = 'application/vnd.google-apps.folder';

// ---------------------------------------------------------------------------
// LANGUAGES: the one list to edit when adding a language.
//
// Everything the page and n8n need to know about a language is on its line
// here, except its word lists, which live in n8n's "Stopword lists" node.
// README → "Adding a language" has the checklist.
//
//   code      Key used everywhere: the page, the log, file names, and the
//             name of its stopword list in n8n. YAKE's keys are mostly the
//             ISO code, with two exceptions: Czech is 'cz' and Brazilian
//             Portuguese 'br'. Lower case, 2 or 3 letters, optionally with a
//             suffix ('sr-cyrl').
//   label     Shown on the page, sent to the AI ("You are a terminologist
//             for …") and used to find a glossary's target-term column.
//   tmx       What TMX/XLIFF files call it: every code, comma-separated,
//             two-letter and three-letter (memoQ sometimes writes 'eng').
//             Each matches with or without a region, so 'pt' takes 'pt-BR'.
//   use       How far it can be used. Each level includes the ones below it.
//               'source'     source language of an extraction; also target
//                            (the stage 1 tokeniser reads Latin script only)
//               'target'     target of translation suggestions and memoQ
//                            wildcards (any script with spaces between words)
//               'wildcards'  target of wildcards-only jobs (for languages
//                            written without spaces, which translation
//                            matching can't split into words)
//   inflects  false if terms never change form, so they never need memoQ
//             wildcards and the AI isn't asked. Leave it out otherwise.
// ---------------------------------------------------------------------------
const LANGUAGE_LIST = [
  { code: 'en', label: 'English', tmx: 'en,eng', use: 'source' },
  { code: 'it', label: 'Italian', tmx: 'it,ita', use: 'source' },
  { code: 'fr', label: 'French', tmx: 'fr,fre,fra', use: 'source' },
  { code: 'de', label: 'German', tmx: 'de,ger,deu', use: 'source' },
  { code: 'es', label: 'Spanish', tmx: 'es,spa', use: 'source' },
  { code: 'pt', label: 'Portuguese (European)', tmx: 'pt,por', use: 'source' },
  { code: 'br', label: 'Portuguese (Brazilian)', tmx: 'pt,por', use: 'source' },
  { code: 'nl', label: 'Dutch', tmx: 'nl,dut,nld', use: 'source' },
  { code: 'da', label: 'Danish', tmx: 'da,dan', use: 'source' },
  { code: 'sv', label: 'Swedish', tmx: 'sv,swe', use: 'source' },
  { code: 'no', label: 'Norwegian', tmx: 'nb,no,nn,nob,nor,nno', use: 'source' },
  { code: 'fi', label: 'Finnish', tmx: 'fi,fin', use: 'source' },
  { code: 'pl', label: 'Polish', tmx: 'pl,pol', use: 'source' },
  { code: 'cz', label: 'Czech', tmx: 'cs,cze,ces', use: 'source' },
  { code: 'sk', label: 'Slovak', tmx: 'sk,slo,slk', use: 'source' },
  { code: 'sl', label: 'Slovenian', tmx: 'sl,slv', use: 'source' },
  { code: 'hr', label: 'Croatian', tmx: 'hr,hrv', use: 'source' },
  { code: 'ro', label: 'Romanian', tmx: 'ro,rum,ron', use: 'source' },
  { code: 'hu', label: 'Hungarian', tmx: 'hu,hun', use: 'source' },
  { code: 'et', label: 'Estonian', tmx: 'et,est', use: 'source' },
  { code: 'lv', label: 'Latvian', tmx: 'lv,lav', use: 'source' },
  { code: 'lt', label: 'Lithuanian', tmx: 'lt,lit', use: 'source' },
  { code: 'tr', label: 'Turkish', tmx: 'tr,tur', use: 'source' },
  { code: 'id', label: 'Indonesian', tmx: 'id,ind', use: 'source' },
  // Target only. Serbian is Latin script but has no stopword list of its own
  // (n8n borrows Croatian's); the others aren't Latin script.
  { code: 'sr', label: 'Serbian (Latin)', tmx: 'sr,sh,srp,hbs', use: 'target' },
  { code: 'bg', label: 'Bulgarian', tmx: 'bg,bul', use: 'target' },
  { code: 'el', label: 'Greek', tmx: 'el,gre,ell', use: 'target' },
  { code: 'ru', label: 'Russian', tmx: 'ru,rus', use: 'target' },
  { code: 'uk', label: 'Ukrainian', tmx: 'uk,ukr', use: 'target' },
  { code: 'ky', label: 'Kyrgyz', tmx: 'ky,kir', use: 'target' },
  { code: 'kk', label: 'Kazakh', tmx: 'kk,kaz', use: 'target' },
  // Wildcards-only jobs: written without spaces between words.
  // Japanese is a judgement call: its nouns, most glossary terms, don't
  // inflect, but verbs and adjectives do; remove `inflects: false` to have
  // the AI list forms as for other languages. Korean, if added, should keep
  // inflects: particles attach to nouns (상금 심볼 → 상금 심볼이).
  { code: 'zh', label: 'Chinese', tmx: 'zh,chi,zho', use: 'wildcards', inflects: false },
  { code: 'ja', label: 'Japanese', tmx: 'ja,jpn', use: 'wildcards', inflects: false },
  { code: 'th', label: 'Thai', tmx: 'th,tha', use: 'wildcards', inflects: false },
];

// The three lists the page offers, built from LANGUAGE_LIST.
const USE_LEVEL_ = { source: 3, target: 2, wildcards: 1 };
function languagesFor_(minUse) {
  return LANGUAGE_LIST
    .filter(function (l) { return USE_LEVEL_[l.use] >= USE_LEVEL_[minUse]; })
    .sort(function (a, b) { return a.label.localeCompare(b.label); });
}
const LANGUAGES = LANGUAGE_LIST.filter(function (l) { return l.use === 'source'; }); // kept in list order
const TARGET_LANGUAGES = languagesFor_('target');
const WILDCARD_TARGET_LANGUAGES = languagesFor_('wildcards');

// Tuning settings: defaults match n8n; min/max are enforced here and in n8n.
// `help` is shown in the question-mark tooltip next to each setting.
const TUNING = {
  ngram_max: {
    def: 4, min: 1, max: 6, step: 1, label: 'Longest term (words)',
    help: 'The longest phrase, in words, that can become a term. 4 catches terms like "pressure relief valve body". Higher values find longer terms but add more noise.',
  },
  top_n: {
    def: 500, min: 10, max: 5000, step: 10, label: 'Maximum terms returned',
    help: 'How many terms the glossary keeps, best-scoring first. Lower it for a shorter, more focused list.',
  },
  min_segments: {
    def: 2, min: 1, max: 50, step: 1, label: 'Minimum segments a term must appear in',
    help: 'A term must appear in at least this many different segments. 2 drops one-off phrases. Raise it for large memories; use 1 for very small files.',
  },
  min_chars: {
    def: 15, min: 0, max: 200, step: 1, label: 'Ignore segments shorter than (characters)',
    help: 'Segments shorter than this are skipped, such as button labels or "OK". Set 0 to read everything, which suits UI strings or game text.',
  },
  include_examples: {
    def: 3, min: 0, max: 10, step: 1, label: 'Example segments kept per term',
    help: 'How many example segments appear next to each term in the glossary. AI review uses up to 2 of them to write definitions.',
  },
  dedupe_threshold: {
    def: 0.85, min: 0.5, max: 1, step: 0.01, label: 'Near-duplicate merge threshold (higher merges less)',
    help: 'How alike two terms of the same length must be in spelling to merge into one, such as "colour" and "color". 1 merges only identical terms; lower values merge more.',
  },
  independence_ratio: {
    def: 1.25, min: 1, max: 5, step: 0.05, label: 'Sub-phrase suppression ratio (lower to keep more)',
    help: 'Decides whether a shorter term inside a longer one is kept, e.g. "relief valve" inside "pressure relief valve". It is dropped unless it appears more than this many times as often as the longer term. Lower it to keep more of these; 1 keeps any that also appear on their own.',
  },
};
const DEDUPE_SEGMENTS_HELP = 'Counts each distinct segment once, so text repeated many times, like a recurring disclaimer, does not inflate its terms.';
const NORMALISE_CASE_HELP = 'Glossary best practice: entries in lower case ("pressure valve", not "Pressure Valve"). Brands, proper nouns and acronyms keep their capitals ("Siemens", "PowerPoint", "ISO"). Decided from how the files write each word mid-sentence, so capitals that come only from headings or the start of a sentence are dropped. Languages that always capitalise nouns, such as German, keep them.';

// AI review brief. Keys must match AI_FOCUS in the n8n "Read request" node
// and FOCUS in "Build AI request".
const AI_FOCUS = [
  { key: 'general', label: 'General terminology' },
  { key: 'ui', label: 'User interface and software strings' },
  { key: 'technical', label: 'Technical documentation' },
  { key: 'marketing', label: 'Marketing and brand content' },
  { key: 'legal', label: 'Legal and compliance' },
  { key: 'life_sciences', label: 'Life sciences and medical' },
  { key: 'finance', label: 'Finance' },
];
const AI_DOMAIN_MAX = 120;
const AI_INSTRUCTIONS_MAX = 2000;

// New language requests. Kept in their own sheet, not the job log: the team
// can only view the job log, and the page runs as the person using it.
const LANGUAGE_SHEET_NAME = 'Requests';
const LANGUAGE_HEADERS = ['requested_at', 'requested_by', 'language', 'needed_for', 'client', 'needed_by', 'notes', 'status'];
const LANGUAGE_NOTES_MAX = 1000;
const LANGUAGE_USES = {
  source: 'Source language (glossary building)',
  target: 'Target language for translation suggestions (glossary building)',
  wildcards: 'Target language for memoQ wildcards (wildcard optimisation)',
};

// ---------------------------------------------------------------------------
// Web app entry point
// ---------------------------------------------------------------------------

// The landing page lists the tools; `?tool=<key>` opens one. Glossary
// building and wildcard optimisation are the two job types of the job page.
// Term extraction is in development, so it has a card but no page yet.
const TOOLS = {
  glossary: { page: 'Index', mode: 'extract', title: 'Glossary building' },
  wildcards: { page: 'Index', mode: 'wildcards', title: 'Wildcard optimisation' },
  language: { page: 'Request', title: 'New language request' },
};

function doGet(e) {
  const key = String((e && e.parameter && e.parameter.tool) || '');
  const tool = Object.prototype.hasOwnProperty.call(TOOLS, key) ? TOOLS[key] : null;
  const t = HtmlService.createTemplateFromFile(tool ? tool.page : 'Landing');
  t.appTitle = APP_TITLE;
  t.appUrl = ScriptApp.getService().getUrl();
  t.toolTitle = tool ? tool.title : APP_TITLE;
  t.mode = (tool && tool.mode) || '';
  t.user = currentUser_();
  // The landing page links to the job log and working folder; before setup()
  // has run there are none, and the page still loads.
  t.logSheetUrl = '';
  t.workFolderUrl = '';
  try {
    const cfg = getConfig_();
    t.logSheetUrl = 'https://docs.google.com/spreadsheets/d/' + cfg.logSheetId;
    t.workFolderUrl = folderUrl_(cfg.workFolderId);
  } catch (err) { /* shown on the tool pages instead */ }
  t.languagesJson = JSON.stringify({
    source: LANGUAGES.map(function (l) { return l.label; }).sort(),
    target: TARGET_LANGUAGES.map(function (l) { return l.label; }),
    wildcards: WILDCARD_TARGET_LANGUAGES.map(function (l) { return l.label; }),
  });
  return t.evaluate()
    .setTitle(tool ? tool.title + ' · ' + APP_TITLE : APP_TITLE)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** For templates: <?!= include_('Styles') ?> pastes in another HTML file. */
function include_(name) {
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

// ---------------------------------------------------------------------------
// Functions called from the page (google.script.run)
// ---------------------------------------------------------------------------

function getAppConfig() {
  const cfg = getConfig_();
  return {
    title: APP_TITLE,
    user: currentUser_(),
    languages: LANGUAGES.map(function (l) { return { code: l.code, label: l.label }; }),
    targetLanguages: TARGET_LANGUAGES.map(function (l) { return { code: l.code, label: l.label }; }),
    wildcardTargetLanguages: WILDCARD_TARGET_LANGUAGES.map(function (l) { return { code: l.code, label: l.label, inflects: l.inflects !== false }; }),
    tuning: TUNING,
    dedupeSegmentsHelp: DEDUPE_SEGMENTS_HELP,
    normaliseCaseHelp: NORMALISE_CASE_HELP,
    aiFocus: AI_FOCUS,
    aiLimits: { domain: AI_DOMAIN_MAX, instructions: AI_INSTRUCTIONS_MAX },
    limits: { maxFileMb: MAX_FILE_MB, maxFiles: MAX_FILES_PER_JOB, extensions: ALLOWED_EXTENSIONS, wildcardExtensions: WILDCARD_EXTENSIONS, glossaryExtensions: GLOSSARY_EXTENSIONS },
    workFolderUrl: folderUrl_(cfg.workFolderId),
    logSheetUrl: 'https://docs.google.com/spreadsheets/d/' + cfg.logSheetId,
  };
}

/**
 * Checks a pasted folder link: first with the person's own access, then by
 * asking n8n whether its Google account can use it. `purpose` is 'input'
 * or 'output'.
 */
function checkFolder(link, purpose, mode) {
  purpose = purpose === 'output' ? 'output' : 'input';
  const info = inspectFolderAsUser_(link, purpose, mode);
  let n8n;
  try {
    const reply = callN8n_({ action: 'check', folders: [{ purpose: purpose, id: info.id }] });
    n8n = { ok: !!reply.ok, problems: reply.problems || [], account: reply.n8n_account || '' };
  } catch (e) {
    n8n = { ok: false, problems: [e.message], account: '', unreachable: true };
  }
  info.n8n = n8n;
  return info;
}

/**
 * One page of folders for the page's folder browser, read with the person's
 * own Drive access. `where` is a folder ID ('root' is My Drive), or one of
 * the lists that aren't folders themselves: 'drives' (their shared drives),
 * 'shared' (shared with them) and 'search' (folder names containing `query`).
 * Folders only; files are never listed.
 *
 * Returns { folder, items, next }: `folder` is the opened folder (null for
 * the lists), `items` its subfolders, `next` the token for the next page.
 * `canAdd` says whether the person can save into a folder.
 */
function browseFolders(where, query, pageToken) {
  where = String(where || 'root');
  const page = function (args) {
    if (pageToken) args.pageToken = String(pageToken);
    return args;
  };
  const item = function (f) {
    return { id: f.id, name: f.name, canAdd: !!(f.capabilities && f.capabilities.canAddChildren) };
  };
  const byName = function (a, b) { return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }); };
  const fields = 'nextPageToken,files(id,name,capabilities(canAddChildren))';
  const folders = "mimeType='" + FOLDER_MIME + "' and trashed=false";

  if (where === 'drives') {
    const r = Drive.Drives.list(page({ pageSize: BROWSE_PAGE_SIZE, fields: 'nextPageToken,drives(id,name,capabilities(canAddChildren))' }));
    return { folder: null, items: (r.drives || []).map(item).sort(byName), next: r.nextPageToken || '' };
  }
  if (where === 'shared' || where === 'search') {
    let q = folders;
    const args = { pageSize: BROWSE_PAGE_SIZE, fields: fields, supportsAllDrives: true };
    if (where === 'shared') {
      q = 'sharedWithMe and ' + q;
    } else {
      const text = String(query || '').trim().slice(0, 100);
      if (!text) return { folder: null, items: [], next: '' };
      q = "name contains '" + text.replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "' and " + q;
      args.corpora = 'allDrives';
      args.includeItemsFromAllDrives = true;
    }
    args.q = q;
    const r = Drive.Files.list(page(args));
    return { folder: null, items: (r.files || []).map(item).sort(byName), next: r.nextPageToken || '' };
  }

  let meta;
  try {
    meta = Drive.Files.get(where, { fields: 'id,name,mimeType,trashed,driveId,capabilities(canAddChildren)', supportsAllDrives: true });
  } catch (e) {
    throw new Error("You don't have access to that folder any more.");
  }
  if (meta.mimeType !== FOLDER_MIME || meta.trashed) throw new Error('That folder is no longer available.');
  const args = { q: "'" + meta.id + "' in parents and " + folders, orderBy: 'name_natural', pageSize: BROWSE_PAGE_SIZE, fields: fields, supportsAllDrives: true };
  let r;
  if (meta.driveId) {
    args.includeItemsFromAllDrives = true;
    try {
      r = Drive.Files.list(page(Object.assign({ corpora: 'drive', driveId: meta.driveId }, args)));
    } catch (e) {
      // A folder shared from a shared drive the person isn't a member of.
      r = Drive.Files.list(page(Object.assign({ corpora: 'allDrives' }, args)));
    }
  } else {
    r = Drive.Files.list(page(args));
  }
  const folder = item(meta);
  folder.url = folderUrl_(meta.id);
  return { folder: folder, items: (r.files || []).map(item), next: r.nextPageToken || '' };
}

/** Folder browser: makes a new folder inside `parentId`, as the person. */
function createBrowseFolder(parentId, name) {
  name = String(name || '').trim();
  if (!name) throw new Error('Type a name for the new folder.');
  if (name.length > 200) throw new Error('That name is too long.');
  let created;
  try {
    const parent = parentId === 'root' ? DriveApp.getRootFolder() : DriveApp.getFolderById(String(parentId));
    created = parent.createFolder(name);
  } catch (e) {
    throw new Error("You can't add folders here. You need edit access.");
  }
  return { id: created.getId(), name: created.getName(), canAdd: true, url: folderUrl_(created.getId()) };
}

/**
 * Upload path, step 1: create the job's folders in the working folder and
 * remember them for this person for six hours.
 */
function prepareUpload(form) {
  validateForm_(form);
  const fileCount = Number(form.file_count) || 0;
  if (fileCount < 1) throw new Error('Add at least one file.');
  if (fileCount > MAX_FILES_PER_JOB) throw new Error('At most ' + MAX_FILES_PER_JOB + ' files per job.');

  const jobId = newJobId_();
  const folders = createJobFolders_(jobId, String(form.client).trim(), true, form.output_mode !== 'folder');
  folders.mode = modeOf_(form);
  CacheService.getUserCache().put('job:' + jobId, JSON.stringify(folders), 21600);
  return { jobId: jobId };
}

/**
 * Upload path, step 2: one call per file. `base64` excludes the data-URL prefix.
 * Files from a chosen folder arrive as "sub/name.tmx"; slashes become "_".
 */
function uploadFile(jobId, fileName, base64) {
  const folders = pendingJob_(jobId);
  const name = String(fileName || '').replace(/[\\/]/g, '_').slice(0, 200);
  const ext = (name.split('.').pop() || '').toLowerCase();
  const allowed = extensionsFor_(folders.mode);
  if (allowed.indexOf(ext) === -1) {
    throw new Error('"' + name + '": only ' + allowed.join(', ') + ' files are accepted.');
  }
  const bytes = Utilities.base64Decode(String(base64 || ''));
  if (!bytes.length) throw new Error('"' + name + '" is empty.');
  if (bytes.length > MAX_FILE_MB * 1024 * 1024) throw new Error('"' + name + '" is larger than ' + MAX_FILE_MB + ' MB.');
  // Stored as an opaque file so Drive doesn't try to convert it.
  DriveApp.getFolderById(folders.input).createFile(Utilities.newBlob(bytes, 'application/octet-stream', name));
  return { name: name, bytes: bytes.length };
}

/**
 * Starts a job: works out the folders, then sends n8n one request.
 * `jobId` is set for the upload path (from prepareUpload), empty otherwise.
 * Returns once n8n has accepted the job; the work carries on in n8n.
 */
function submitJob(form, jobId) {
  validateForm_(form);
  const user = currentUser_();
  const client = String(form.client).trim();
  const lang = languageOf_(form.source_lang);
  const mode = modeOf_(form);
  const inputMode = form.input_mode === 'folder' ? 'folder' : 'upload';
  const outputMode = form.output_mode === 'folder' ? 'folder' : 'job';

  let folders;
  let fileNames;
  if (inputMode === 'upload') {
    folders = pendingJob_(jobId);
    fileNames = listFileNames_(folders.input);
    if (!fileNames.length) throw new Error('No files arrived for this job. Try submitting again.');
  } else {
    const src = inspectFolderAsUser_(form.input_folder, 'input', mode);
    if (!src.usable.length) throw new Error('"' + src.name + '" has no ' + extList_(mode) + ' files directly inside it.');
    jobId = newJobId_();
    folders = { input: src.id };
    fileNames = src.usable.map(function (f) { return f.name; });
  }

  if (mode === 'wildcards') {
    const glossaries = fileNames.filter(function (n) { return GLOSSARY_EXTENSIONS.indexOf(n.split('.').pop().toLowerCase()) !== -1; });
    if (glossaries.length !== 1) {
      throw new Error(glossaries.length ? 'Use exactly one glossary (.xlsx or .csv); found ' + glossaries.length + ': ' + glossaries.join(', ') + '.'
        : 'Add the glossary (.xlsx or .csv).');
    }
  }

  if (outputMode === 'folder') {
    folders.output = inspectFolderAsUser_(form.output_folder, 'output', mode).id;
  } else if (!folders.output) {
    const made = createJobFolders_(jobId, client, false, true);
    folders.output = made.output;
    folders.job = made.job;
  }

  const settings = {
    dedupe_segments: form.dedupe_segments !== false,
    run_ai_review: form.run_ai_review === true,
    ai_review_approved: form.run_ai_review === true && form.ai_review_approved === true,
    suggest_translations: mode === 'extract' && form.suggest_translations === true,
    normalise_case: form.normalise_case !== false,
    ai_focus: '',
    ai_domain: '',
    ai_instructions: '',
  };
  // The brief only matters (and is only kept) when AI review is requested.
  if (settings.run_ai_review) {
    const focus = AI_FOCUS.filter(function (f) { return f.key === form.ai_focus; })[0];
    settings.ai_focus = focus ? focus.key : 'general';
    settings.ai_domain = String(form.ai_domain || '').replace(/\s+/g, ' ').trim().slice(0, AI_DOMAIN_MAX);
    settings.ai_instructions = String(form.ai_instructions || '').trim().slice(0, AI_INSTRUCTIONS_MAX);
  }
  if (settings.suggest_translations || mode === 'wildcards') {
    const target = targetLanguageOf_(form.target_lang, lang.code, mode);
    settings.target_lang = target.code;
    settings.target_tmx = target.tmx;
    settings.target_label = target.label;
    settings.target_inflects = target.inflects !== false;
    // AI translation of terms the files don't translate: only on request, and only with AI review.
    settings.ai_translate_missing = settings.suggest_translations && settings.run_ai_review && form.ai_translate_missing === true;
    settings.add_wildcards = settings.suggest_translations && form.add_wildcards === true;
  }
  if (mode === 'wildcards') settings.target_column = String(form.target_column || '').trim().slice(0, 80);
  Object.keys(TUNING).forEach(function (key) { settings[key] = clampNumber_(form[key], TUNING[key]); });

  const reply = callN8n_({
    action: 'start',
    job: {
      job_id: jobId,
      mode: mode,
      client: client,
      source_lang: lang.code,
      tmx_lang: lang.tmx,
      submitted_by: user,
      submitted_at: new Date().toISOString(),
      input_mode: inputMode,
      output_mode: outputMode,
      input_folder_id: folders.input,
      output_folder_id: folders.output,
      job_folder_id: folders.job || '',
      file_names: fileNames.sort().join(' | '),
    },
    settings: settings,
  });
  if (!reply.ok) throw new Error(reply.error || 'n8n did not accept the job.');
  if (jobId) CacheService.getUserCache().remove('job:' + jobId);
  return { jobId: jobId, files: fileNames.length };
}

/** Recent jobs from the log sheet. `scope` is 'mine' or 'all'. */
function listJobs(scope) {
  const user = currentUser_();
  const now = Date.now();
  const rows = readLog_()
    .filter(function (r) { return scope === 'all' || r.submitted_by === user; })
    .sort(function (a, b) { return String(b.submitted_at).localeCompare(String(a.submitted_at)); })
    .slice(0, 40);

  return {
    user: user,
    jobs: rows.map(function (r) {
      const s = settingsOf_(r.settings_json);
      const started = Date.parse(r.started_at || '');
      return {
        job_id: r.job_id,
        status: r.status,
        stale: r.status === 'running' && started && (now - started) > STALE_MINUTES * 60000,
        submitted_at: r.submitted_at,
        submitted_by: r.submitted_by,
        mine: r.submitted_by === user,
        client: r.client,
        source_lang: r.source_lang,
        file_names: r.file_names,
        file_count: r.file_names ? String(r.file_names).split(' | ').length : 0,
        started_at: r.started_at,
        finished_at: r.finished_at,
        terms_returned: r.terms_returned,
        glossary_url: r.glossary_url,
        stage1_url: r.stage1_url,
        manifest_url: r.manifest_url,
        input_url: s.input_mode === 'folder' ? folderUrl_(r.input_folder_id) : '',
        output_url: s.output_mode === 'folder' ? folderUrl_(r.output_folder_id) : '',
        folder_url: r.job_folder_id ? folderUrl_(r.job_folder_id) : '',
        message: r.message,
        ai: aiSummary_(s),
        target_label: s.suggest_translations || s.mode === 'wildcards' ? s.target_label || s.target_lang : '',
        mode: s.mode || 'extract',
      };
    }),
  };
}

/**
 * New language request: adds a row to the language requests sheet and
 * emails LANGUAGE_REQUEST_EMAIL. Either one is enough to count as received;
 * the reply says which worked.
 */
function submitLanguageRequest(req) {
  req = req || {};
  const text = function (v, max, name) {
    const s = String(v || '').trim();
    if (s.length > max) throw new Error(name + ' is too long (' + max + ' characters at most).');
    return s;
  };
  const language = text(req.language, 80, 'Language');
  if (!language) throw new Error('Enter the language you need.');
  const uses = (Array.isArray(req.uses) ? req.uses : []).filter(function (u) { return LANGUAGE_USES[u]; });
  if (!uses.length) throw new Error('Choose what the language is needed for.');
  const client = text(req.client, 80, 'Client or project');
  const neededBy = text(req.needed_by, 10, 'Needed by');
  if (neededBy && !/^\d{4}-\d{2}-\d{2}$/.test(neededBy)) throw new Error('Enter the date as YYYY-MM-DD.');
  const notes = text(req.notes, LANGUAGE_NOTES_MAX, 'Notes');

  const user = currentUser_();
  const now = new Date().toISOString();
  const usesText = uses.map(function (u) { return LANGUAGE_USES[u]; }).join('; ');
  const result = { saved: false, emailed: false };
  const problems = [];

  try {
    const sheet = languageRequestSheet_();
    // A leading ' keeps text such as "=…" from being read as a formula.
    sheet.appendRow([now, user, language, usesText, client, neededBy, notes, 'new'].map(function (v) {
      return /^[=+\-@]/.test(v) ? "'" + v : v;
    }));
    result.saved = true;
  } catch (e) {
    problems.push(e.message);
  }

  const to = String(PropertiesService.getScriptProperties().getProperty('LANGUAGE_REQUEST_EMAIL') || '').trim();
  if (to) {
    try {
      MailApp.sendEmail({
        to: to,
        replyTo: user,
        name: APP_TITLE,
        subject: 'New language request: ' + language,
        body: [
          user + ' has asked for a new language.',
          '',
          'Language:    ' + language,
          'Needed for:  ' + usesText,
          'Client:      ' + (client || '—'),
          'Needed by:   ' + (neededBy || '—'),
          'Notes:       ' + (notes || '—'),
          '',
          result.saved ? 'It has been added to the language requests sheet.' : 'It could NOT be added to the language requests sheet: ' + problems.join(' '),
        ].join('\n'),
      });
      result.emailed = true;
    } catch (e) {
      problems.push("The email couldn't be sent (" + e.message + ').');
    }
  }

  if (!result.saved && !result.emailed) {
    throw new Error(problems.join(' ') || "Language requests aren't set up yet. Ask the app's owner to run setup() again.");
  }
  return result;
}

// ---------------------------------------------------------------------------
// One-time setup: run from the Apps Script editor by whoever manages the app
// ---------------------------------------------------------------------------

/**
 * Creates the working folder (for uploads and default result folders) and the
 * log sheet, and stores their IDs. Safe to run again.
 *
 * To create them in a Shared Drive (recommended), first set the Script
 * Property PARENT_FOLDER_ID to a folder there, then run setup().
 */
function setup() {
  const props = PropertiesService.getScriptProperties();
  const parentId = props.getProperty('PARENT_FOLDER_ID');
  const parent = parentId ? DriveApp.getFolderById(parentId) : DriveApp.getRootFolder();

  let work = existingFolder_(props.getProperty('WORK_FOLDER_ID'));
  if (!work) {
    work = parent.createFolder(APP_TITLE + ' - jobs');
    props.setProperty('WORK_FOLDER_ID', work.getId());
  }

  let ss = null;
  const sheetId = props.getProperty('LOG_SHEET_ID');
  if (sheetId) {
    try { ss = SpreadsheetApp.openById(sheetId); } catch (e) { ss = null; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(APP_TITLE + ' - job log');
    DriveApp.getFileById(ss.getId()).moveTo(parent);
    props.setProperty('LOG_SHEET_ID', ss.getId());
  }
  let sheet = ss.getSheetByName(LOG_SHEET_NAME);
  if (!sheet) {
    sheet = ss.getSheets()[0];
    sheet.setName(LOG_SHEET_NAME);
  }
  // Plain text everywhere, so timestamps and IDs stay exactly as n8n wrote them.
  sheet.getRange(1, 1, sheet.getMaxRows(), HEADERS.length).setNumberFormat('@');
  sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold');
  sheet.setFrozenRows(1);

  let requests = null;
  const requestsId = props.getProperty('LANGUAGE_SHEET_ID');
  if (requestsId) {
    try { requests = SpreadsheetApp.openById(requestsId); } catch (e) { requests = null; }
  }
  if (!requests) {
    requests = SpreadsheetApp.create(APP_TITLE + ' - language requests');
    DriveApp.getFileById(requests.getId()).moveTo(parent);
    props.setProperty('LANGUAGE_SHEET_ID', requests.getId());
  }
  let reqSheet = requests.getSheetByName(LANGUAGE_SHEET_NAME);
  if (!reqSheet) {
    reqSheet = requests.getSheets()[0];
    reqSheet.setName(LANGUAGE_SHEET_NAME);
  }
  reqSheet.getRange(1, 1, reqSheet.getMaxRows(), LANGUAGE_HEADERS.length).setNumberFormat('@');
  reqSheet.getRange(1, 1, 1, LANGUAGE_HEADERS.length).setValues([LANGUAGE_HEADERS]).setFontWeight('bold');
  reqSheet.setFrozenRows(1);

  const missing =['N8N_WEBHOOK_URL', 'N8N_WEBHOOK_KEY', 'CF_ACCESS_CLIENT_ID', 'CF_ACCESS_CLIENT_SECRET']
    .filter(function (k) { return !props.getProperty(k); });

  const summary = [
    'Setup complete.',
    'Working folder:  ' + folderUrl_(work.getId()),
    'Log sheet:       ' + ss.getUrl(),
    'Log sheet ID:    ' + ss.getId() + '   <- paste into the n8n Google Sheets nodes',
    'Language requests: ' + requests.getUrl(),
    '',
    'Share:',
    '  working folder     team: Editor (Contributor in a shared drive) · n8n account: Editor',
    '  log sheet          team: Viewer · n8n account: Editor',
    '  language requests  team: Editor',
    missing.length ? '\nStill to set in Script Properties: ' + missing.join(', ') : '',
    props.getProperty('LANGUAGE_REQUEST_EMAIL') ? '' : '\nOptional: set LANGUAGE_REQUEST_EMAIL in Script Properties to be emailed about new language requests.',
  ].join('\n');
  Logger.log(summary);
  return summary;
}

/** Run from the editor after setting the properties: sends a harmless folder check. */
function testConnection() {
  const cfg = getConfig_();
  const reply = callN8n_({ action: 'check', folders: [{ purpose: 'output', id: cfg.workFolderId }] });
  Logger.log(JSON.stringify(reply, null, 2));
  return reply;
}

/**
 * Checks LANGUAGE_LIST for mistakes after you edit it: run it from the
 * editor before deploying. Logs what each language is offered for, and the
 * codes that need a stopword list in n8n's "Stopword lists" node.
 */
function checkLanguages() {
  const problems = [];
  const seen = {};
  LANGUAGE_LIST.forEach(function (l, i) {
    const where = (l.label || 'entry ' + (i + 1)) + ': ';
    if (!/^[a-z]{2,3}(-[a-z]{2,4})?$/.test(l.code || '')) problems.push(where + 'code "' + l.code + '" must be 2 or 3 lower-case letters, optionally with a suffix such as "-cyrl".');
    if (seen[l.code]) problems.push(where + 'code "' + l.code + '" is also used by ' + seen[l.code] + '.');
    seen[l.code] = l.label;
    if (!l.label) problems.push(where + 'no label.');
    if (!USE_LEVEL_[l.use]) problems.push(where + 'use must be "source", "target" or "wildcards", not "' + l.use + '".');
    const codes = String(l.tmx || '').split(',');
    if (!l.tmx || codes.some(function (c) { return !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/.test(c); })) {
      problems.push(where + 'tmx "' + l.tmx + '" must be lower-case codes separated by commas, with no spaces, e.g. "cs,cze,ces".');
    }
    if (l.inflects !== undefined && typeof l.inflects !== 'boolean') problems.push(where + 'inflects must be true or false (or left out).');
  });
  const lines = [
    'Source languages: ' + LANGUAGES.map(function (l) { return l.label; }).join(', '),
    'Translation targets: ' + TARGET_LANGUAGES.map(function (l) { return l.label; }).join(', '),
    'Wildcards-only targets: ' + WILDCARD_TARGET_LANGUAGES.map(function (l) { return l.label + (l.inflects === false ? ' (no wildcards needed)' : ''); }).join(', '),
    'Codes that need a stopword list in n8n ("Stopword lists"): ' + TARGET_LANGUAGES.map(function (l) { return l.code; }).join(', '),
    problems.length ? 'PROBLEMS:\n  ' + problems.join('\n  ') : 'No problems found.',
  ];
  Logger.log(lines.join('\n\n'));
  if (problems.length) throw new Error(problems.length + ' problem(s) in LANGUAGE_LIST; see the log.');
  return lines.join('\n\n');
}

// ---------------------------------------------------------------------------
// n8n
// ---------------------------------------------------------------------------

/**
 * POSTs to the n8n webhook and returns the parsed JSON reply. Turns the
 * usual failures (Cloudflare, wrong key, workflow off, n8n down) into
 * messages that say what to fix.
 */
function callN8n_(body) {
  const props = PropertiesService.getScriptProperties();
  // Trimmed: a space or line break picked up when pasting a value would
  // otherwise make n8n or Cloudflare reject every request.
  const prop = (name) => String(props.getProperty(name) || '').trim();
  const url = prop('N8N_WEBHOOK_URL');
  if (!url) throw new Error('The app is not connected to n8n yet (N8N_WEBHOOK_URL is not set).');

  const headers = {
    'X-Terminology-Key': prop('N8N_WEBHOOK_KEY'),
    'CF-Access-Client-Id': prop('CF_ACCESS_CLIENT_ID'),
    'CF-Access-Client-Secret': prop('CF_ACCESS_CLIENT_SECRET'),
  };
  const extra = prop('N8N_EXTRA_HEADERS');
  if (extra) {
    try {
      const parsed = JSON.parse(extra);
      Object.keys(parsed).forEach(function (k) { headers[k.trim()] = String(parsed[k]).trim(); });
    } catch (e) {
      throw new Error('N8N_EXTRA_HEADERS is not valid JSON.');
    }
  }

  let res;
  try {
    res = UrlFetchApp.fetch(url, {
      method: 'post',
      contentType: 'application/json',
      payload: JSON.stringify(body),
      headers: headers,
      muteHttpExceptions: true,
      followRedirects: false,
    });
  } catch (e) {
    throw new Error("Couldn't reach n8n (" + e.message + '). Try again in a minute; if it keeps happening, n8n may be down.');
  }

  const code = res.getResponseCode();
  const type = String(res.getHeaders()['Content-Type'] || res.getHeaders()['content-type'] || '');
  const text = res.getContentText();
  let json = null;
  if (type.indexOf('json') !== -1) {
    try { json = JSON.parse(text); } catch (e) { json = null; }
  }

  if (json && (json.ok !== undefined)) return json;                 // n8n's own reply, accepted or not
  if (code >= 300 && code < 400) throw new Error('Cloudflare redirected the request to a login page. Check CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET.');
  if (code === 403 && type.indexOf('html') !== -1) throw new Error('Cloudflare blocked the request. Check the Cloudflare Access service token.');
  if (code === 401 || code === 403) throw new Error('n8n rejected the request key. Check N8N_WEBHOOK_KEY matches the Header Auth credential on the Webhook node.');
  if (code === 404) throw new Error('n8n has no active workflow at that address. Check the terminology workflow is activated and N8N_WEBHOOK_URL is its production URL.');
  if (code === 524 || code === 504) throw new Error('n8n took too long to answer. Try again in a minute.');
  if (code >= 500) throw new Error('n8n hit an error before accepting the job (HTTP ' + code + '). Check its executions list.');
  throw new Error('Unexpected reply from n8n (HTTP ' + code + ').');
}

// ---------------------------------------------------------------------------
// Drive (all as the person using the page)
// ---------------------------------------------------------------------------

/** Accepts a folder URL (My Drive or shared drive) or a bare folder ID. */
function parseFolderId_(input) {
  const s = String(input || '').trim();
  const m = s.match(/\/folders\/([-\w]{10,})/) || s.match(/[?&]id=([-\w]{10,})/) || s.match(/^([-\w]{10,})$/);
  return m ? m[1] : null;
}

/**
 * Checks a folder with the person's own Drive access and, for a source
 * folder, lists the usable files. Throws an Error meant for the person.
 */
function inspectFolderAsUser_(link, purpose, mode) {
  const id = parseFolderId_(link);
  if (!id) throw new Error('Paste a Google Drive folder link. It contains /folders/ followed by the folder ID.');
  let meta;
  try {
    meta = Drive.Files.get(id, {
      fields: 'id,name,mimeType,trashed,capabilities(canAddChildren,canListChildren)',
      supportsAllDrives: true,
    });
  } catch (e) {
    throw new Error("You don't have access to that folder, or the link is incomplete.");
  }
  if (meta.mimeType !== FOLDER_MIME) throw new Error('That link is to a file, not a folder.');
  if (meta.trashed) throw new Error('"' + meta.name + '" is in the bin.');
  const caps = meta.capabilities || {};
  if (purpose === 'output' && !caps.canAddChildren) {
    throw new Error('You need edit access to "' + meta.name + '" to save results there.');
  }

  const info = { id: meta.id, name: meta.name, url: folderUrl_(meta.id), usable: [], skipped: [], truncated: false, totalBytes: 0 };
  if (purpose === 'input') {
    // Only files directly in the folder; subfolders are not searched.
    const it = DriveApp.getFolderById(meta.id).getFiles();
    let seen = 0;
    while (it.hasNext()) {
      if (seen >= MAX_FOLDER_SCAN) { info.truncated = true; break; }
      const f = it.next();
      seen += 1;
      const name = f.getName();
      const ext = (name.split('.').pop() || '').toLowerCase();
      if (extensionsFor_(mode).indexOf(ext) !== -1 && f.getMimeType().indexOf('application/vnd.google-apps') !== 0) {
        info.usable.push({ name: name, bytes: f.getSize() });
        info.totalBytes += f.getSize();
      } else {
        info.skipped.push(name);
      }
    }
  }
  return info;
}

/** Creates <working folder>/<job id - client>/ with input/ and/or output/. */
function createJobFolders_(jobId, client, withInput, withOutput) {
  let work;
  try {
    work = DriveApp.getFolderById(getConfig_().workFolderId);
  } catch (e) {
    throw new Error("You don't have access to the app's working folder. Ask for it to be shared with you, or choose your own folders.");
  }
  let job;
  try {
    job = work.createFolder(jobId + ' - ' + safeName_(client));
  } catch (e) {
    throw new Error("You can't add files to the app's working folder. Ask for edit access, or choose your own folders.");
  }
  return {
    job: job.getId(),
    input: withInput ? job.createFolder('input').getId() : '',
    output: withOutput ? job.createFolder('output').getId() : '',
  };
}

function pendingJob_(jobId) {
  const raw = jobId && CacheService.getUserCache().get('job:' + jobId);
  if (!raw) throw new Error('This upload has expired or belongs to someone else. Start again.');
  return JSON.parse(raw);
}

function listFileNames_(folderId) {
  const names = [];
  const it = DriveApp.getFolderById(folderId).getFiles();
  while (it.hasNext()) names.push(it.next().getName());
  return names;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getConfig_() {
  const props = PropertiesService.getScriptProperties();
  const cfg = { workFolderId: props.getProperty('WORK_FOLDER_ID'), logSheetId: props.getProperty('LOG_SHEET_ID') };
  if (!cfg.workFolderId || !cfg.logSheetId) {
    throw new Error('The app has not been set up yet. Run setup() once from the Apps Script editor.');
  }
  return cfg;
}

function languageRequestSheet_() {
  const id = PropertiesService.getScriptProperties().getProperty('LANGUAGE_SHEET_ID');
  if (!id) throw new Error("The language requests sheet isn't set up yet (run setup() again).");
  let sheet;
  try {
    sheet = SpreadsheetApp.openById(id).getSheetByName(LANGUAGE_SHEET_NAME);
  } catch (e) {
    throw new Error("You can't add to the language requests sheet. Ask for edit access to it.");
  }
  if (!sheet) throw new Error('The "' + LANGUAGE_SHEET_NAME + '" tab is missing from the language requests sheet.');
  return sheet;
}

function currentUser_() {
  return Session.getActiveUser().getEmail() || 'unknown';
}

function validateForm_(form) {
  const client = String((form && form.client) || '').trim();
  if (!client) throw new Error('Client is required.');
  if (client.length > 80) throw new Error('Client name is too long.');
  const lang = languageOf_(form.source_lang);
  if (form.suggest_translations === true || modeOf_(form) === 'wildcards') targetLanguageOf_(form.target_lang, lang.code, modeOf_(form));
}

function modeOf_(form) { return form && form.mode === 'wildcards' ? 'wildcards' : 'extract'; }
function extensionsFor_(mode) { return mode === 'wildcards' ? WILDCARD_EXTENSIONS : ALLOWED_EXTENSIONS; }

function targetLanguageOf_(code, sourceCode, mode) {
  const list = mode === 'wildcards' ? WILDCARD_TARGET_LANGUAGES : TARGET_LANGUAGES;
  const lang = list.filter(function (l) { return l.code === code; })[0];
  if (!lang) throw new Error('Choose a target language for the translations.');
  if (lang.code === sourceCode) throw new Error('The target language must differ from the source language.');
  return lang;
}

function languageOf_(code) {
  const lang = LANGUAGES.filter(function (l) { return l.code === code; })[0];
  if (!lang) throw new Error('Choose a source language from the list.');
  return lang;
}

function readLog_() {
  let sheet;
  try {
    sheet = SpreadsheetApp.openById(getConfig_().logSheetId).getSheetByName(LOG_SHEET_NAME);
  } catch (e) {
    throw new Error("You can't open the job log. Ask for view access to it.");
  }
  if (!sheet) throw new Error('The "' + LOG_SHEET_NAME + '" tab is missing from the job log.');
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getDisplayValues()[0];
  return sheet.getRange(2, 1, lastRow - 1, header.length).getDisplayValues()
    .filter(function (v) { return v[header.indexOf('job_id')]; })
    .map(function (v) {
      const r = {};
      header.forEach(function (name, i) { r[name] = v[i]; });
      return r;
    });
}

function newJobId_() {
  const stamp = Utilities.formatDate(new Date(), 'Etc/UTC', 'yyyyMMdd-HHmmss');
  const rand = Utilities.getUuid().replace(/-/g, '').slice(0, 4).toLowerCase();
  return 'T' + stamp + '-' + rand;
}

function clampNumber_(value, spec) {
  const n = Number(value);
  if (value === '' || value === null || value === undefined || isNaN(n)) return spec.def;
  const clamped = Math.min(spec.max, Math.max(spec.min, n));
  return spec.step >= 1 ? Math.round(clamped) : Math.round(clamped * 100) / 100;
}

function folderUrl_(id) { return id ? 'https://drive.google.com/drive/folders/' + id : ''; }
function extList_(mode) { return extensionsFor_(mode).map(function (e) { return '.' + e; }).join(' '); }
function safeName_(s) { return String(s).replace(/[^\w .\-]/g, '_').slice(0, 60); }

function existingFolder_(id) {
  if (!id) return null;
  try {
    const f = DriveApp.getFolderById(id);
    return f.isTrashed() ? null : f;
  } catch (e) {
    return null;
  }
}

function settingsOf_(json) {
  try { return JSON.parse(json || '{}'); } catch (e) { return {}; }
}

function aiSummary_(s) {
  if (!s.run_ai_review) return 'off';
  return s.ai_review_approved ? 'requested' : 'requested, not approved';
}
