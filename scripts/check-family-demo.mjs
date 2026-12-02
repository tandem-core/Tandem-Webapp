// Exercise the actual server-side sharing filter without a running Next server.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import ts from 'typescript';
import { randomUUID } from 'node:crypto';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const cache = new Map();
const localData = new Map();
const browser = {
  localStorage: { getItem: (key) => localData.get(key) ?? null, setItem: (key, value) => localData.set(key, value) },
  window: { dispatchEvent() {} },
  document: { cookie: '' },
  crypto: { randomUUID },
  Event: class { constructor(type) { this.type = type; } },

};
function load(filename) {
  filename = path.resolve(filename);
  if (filename.endsWith('.json')) return JSON.parse(fs.readFileSync(filename, 'utf8'));
  if (cache.has(filename)) return cache.get(filename);
  const exports = {};
  cache.set(filename, exports);
  const source = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
  vm.runInNewContext(source, {
    exports,
    ...browser,
    require(id) {
      if (id === 'react') return { useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot() };
      if (id === 'server-only') return {};
      if (id === 'next/headers') return { cookies: async () => ({ get: () => undefined }) };
      const resolved = id.startsWith('@/') ? path.join(root, id.slice(2)) : path.resolve(path.dirname(filename), id);
      return load(path.extname(resolved) ? resolved : resolved + '.ts');
    },
  }, { filename });
  return exports;
}
const familyModule = load(path.join(root, 'lib/family-demo.ts'));
const family = familyModule.selectFamilyData(['01_medication_shared_decision', '02_methotrexate_full_consultation']);
const parent = load(path.join(root, 'lib/demo-visits.ts'));
const { prescriptionEntries } = load(path.join(root, 'lib/prescription-entries.ts'));
const shared = new Set(['01_medication_shared_decision', '02_methotrexate_full_consultation']);
assert.equal(family.sharedVisits.length, 2);
assert.equal(parent.demoVisits.length, 5);
for (const visit of family.sharedVisits) assert.ok(shared.has(visit.conversation.sourceId));
for (const task of family.sharedActionItems) {
  assert.ok(task.visitHref.startsWith('/family-demo/visits#visit-'));
  assert.ok([...shared].some((source) => task.visitHref.endsWith(source)));
}
const medicines = prescriptionEntries(family.sharedVisits);
assert.ok(medicines.length > 0);
for (const entry of medicines) assert.ok(shared.has(entry.conversation.sourceId));
assert.ok(!medicines.some(({ medicine }) => medicine.heardAs === 'Ramipril'));
assert.ok(prescriptionEntries(parent.demoVisits).some(({ medicine }) => medicine.heardAs === 'Ramipril'));
assert.equal(prescriptionEntries([]).length, 0);
assert.equal(familyModule.familyProfile.parentName, 'Helen Doe');
const approved = familyModule.selectFamilyData(['03_prescription_refill_counseling']);
assert.equal(approved.sharedVisits.length, 1);
assert.ok(prescriptionEntries(approved.sharedVisits).some(({ medicine }) => medicine.heardAs === 'Ramipril'));
assert.equal(familyModule.selectFamilyData([]).sharedVisits.length, 0);
const { familyVoice } = load(path.join(root, 'lib/family-demo-config.ts'));
assert.equal(familyVoice('You and Dr. Smith discussed your medicine.'), 'Helen and Dr. Smith discussed Helen’s medicine.');
assert.equal(familyVoice('Confirm the name before you pick up the prescription.'), 'Confirm the name before Helen picks up the prescription.');
assert.equal(familyVoice('You need a test before you start. You take it once a week.'), 'Helen needs a test before Helen starts. Helen takes it once a week.');
assert.equal(familyVoice('If you think of more questions, write them down.'), 'If Helen thinks of more questions, write them down.');
assert.equal(familyVoice("You're ready, but you don't need to start today."), 'Helen is ready, but Helen does not need to start today.');
assert.equal(familyVoice('You said you would call. You discussed the test.'), 'Helen said she would call. Helen discussed the test.');
assert.equal(familyVoice('You were asked whether you take aspirin.'), 'Helen was asked whether she takes aspirin.');
const screeningSummary = load(path.join(root, 'lib/demo-summaries.ts')).demoSummaries['clip:06_three_party_screening_consultation'];
assert.ok(familyVoice(screeningSummary).includes('Helen has to decide'));
const requests = load(path.join(root, 'lib/visit-requests.ts'));
requests.requestVisit('03_prescription_refill_counseling', 'Blood Pressure Refill Check');
requests.requestVisit('03_prescription_refill_counseling', 'Blood Pressure Refill Check');
assert.equal(requests.useVisitRequests().length, 1);
assert.equal(requests.useVisitRequests()[0].status, 'pending');
requests.decideVisitRequest(requests.useVisitRequests()[0].id, 'approved');
assert.equal(requests.useVisitRequests()[0].status, 'approved');
assert.ok(decodeURIComponent(browser.document.cookie).includes('03_prescription_refill_counseling'));
requests.requestVisit('05_anticoagulant_medication_error', 'Blood Thinner Dose Mistake');
requests.decideVisitRequest(requests.useVisitRequests()[1].id, 'declined');
assert.equal(requests.useVisitRequests()[1].status, 'declined');
assert.ok(!decodeURIComponent(browser.document.cookie).includes('05_anticoagulant_medication_error'));
requests.requestVisit('05_anticoagulant_medication_error', 'Blood Thinner Dose Mistake');
assert.equal(requests.useVisitRequests().length, 3);
console.log('Request checks passed: pending state, duplicate prevention, approval grants, decline isolation, and re-request.');
console.log('Family checks passed: scoped visits, action items, prescriptions, empty shares, and unchanged parent records.');

const members = load(path.join(root, 'lib/family-members-store.ts'));
const sharing = load(path.join(root, 'lib/family-sharing.ts'));
assert.equal(members.getFamilyMembers()[0].name, 'Jessica Doe');
members.saveFamilyMembers([...members.getFamilyMembers(), { id: 'test-family', name: 'Test Member', relationship: 'Son', email: 'test@example.com' }]);
assert.equal(members.useFamilyMembers().length, 2);
const directSource = 'new-recorded-visit';
requests.requestVisit(directSource, 'New recorded visit');
sharing.shareVisitWithMembers(directSource, ['lisa', 'test-family']);
assert.ok(sharing.sharedVisitMemberIds(directSource).includes('lisa'));
assert.ok(sharing.sharedVisitMemberIds(directSource).includes('test-family'));
assert.equal(requests.useVisitRequests().find((request) => request.sourceId === directSource).status, 'approved', 'Direct sharing resolves the pending request');
sharing.removeMemberVisitAccess(directSource, 'lisa');
assert.ok(!requests.currentSharedSources().includes(directSource));
assert.ok(!sharing.sharedVisitMemberIds(directSource).includes('lisa'));
assert.ok(sharing.sharedVisitMemberIds(directSource).includes('test-family'), 'Removing one recipient preserves other recipients');
assert.equal(requests.useVisitRequests().find((request) => request.sourceId === directSource).status, 'removed');
requests.requestVisit(directSource, 'New recorded visit');
assert.equal(requests.useVisitRequests().filter((request) => request.sourceId === directSource).at(-1).status, 'pending', 'Revoked visits can be requested again');
sharing.removeMemberVisitAccess('01_medication_shared_decision', 'lisa');
requests.requestVisit('another-visit', 'Another visit');
requests.decideVisitRequest(requests.useVisitRequests().at(-1).id, 'approved');
assert.ok(!requests.currentSharedSources().includes('01_medication_shared_decision'), 'Later approvals do not reintroduce revoked seed shares');
assert.ok(!requests.currentSharedSources().includes(directSource), 'Later approvals do not reintroduce a revoked direct share');
assert.throws(() => sharing.shareVisitWithMembers('private', ['not-a-member']));
sharing.removeMemberVisitAccess(directSource, 'test-family');
assert.equal(sharing.sharedVisitMemberIds(directSource).length, 0);
console.log('Family sharing checks passed: shared member list, direct grants, pending-request resolution, access removal, re-request, and revoked-share isolation.');
