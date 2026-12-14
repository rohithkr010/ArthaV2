// Loaded INTO the app frame by the UI tests (the app's CSP forbids eval, so tests cannot evaluate strings there).
// Importing by the same URLs gives the tests the very module instances the running app uses.
import * as api from '/js/api.js';
import * as forms from '/js/forms.js';
import * as state from '/js/state.js';
import * as util from '/js/util.js';
import * as rec from '/js/views/recurring.js';
import * as notes from '/js/views/notes.js';
import * as acct from '/js/views/accountpanel.js';
import * as sumd from '/js/views/summarydetails.js';
import * as bellm from '/js/views/notifications.js';
import * as nav from '/js/nav.js';
import * as appm from '/js/app.js';
import * as imp from '/js/import/schema.js';
import * as localapp from '/js/local/app.js';
window.__t = { api, forms, state, util, rec, notes, acct, sumd, bellm, nav, appm, imp, localapp };