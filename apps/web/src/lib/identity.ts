/**
 * "What best describes you", QuillHive is for everyone, not only
 * professionals. The stored field is still `identityType` (text column, no
 * DB enum). The 11 legacy values stay first and valid so existing profiles
 * and old API clients keep working; the grouped professions, skills and
 * roles after them are the comprehensive list offered in Settings.
 * A custom entry is stored as `other:<text>` (trimmed, max 60 chars).
 * Keep IDENTITY_VALUES identical to apps/api/src/features/profiles/identity.ts.
 */
export const IDENTITY_VALUES = [
  'everyone', 'creator', 'reader', 'writer', 'artist', 'professional', 'student', 'builder', 'hobbyist', 'community', 'other',
  'photographer', 'videographer', 'musician', 'singer',
  'actor', 'filmmaker', 'graphic-designer', 'illustrator',
  'animator', 'content-creator', 'streamer', 'podcaster',
  'journalist', 'editor', 'copywriter', 'poet',
  'novelist', 'dancer', 'model', 'dj',
  'software-developer', 'web-developer', 'mobile-developer', 'data-analyst',
  'data-scientist', 'ai-engineer', 'cybersecurity-specialist', 'it-support-specialist',
  'product-manager', 'ui-ux-designer', 'devops-engineer', 'game-developer',
  'network-engineer', 'qa-engineer', 'technical-writer',
  'entrepreneur', 'marketer', 'salesperson', 'accountant',
  'banker', 'consultant', 'project-manager', 'human-resources-specialist',
  'real-estate-agent', 'trader', 'business-owner', 'manager',
  'customer-support-specialist', 'virtual-assistant', 'financial-advisor',
  'doctor', 'nurse', 'pharmacist', 'radiographer',
  'physiotherapist', 'dentist', 'psychologist', 'nutritionist',
  'fitness-coach', 'midwife', 'surgeon', 'medical-laboratory-scientist',
  'counsellor', 'veterinarian', 'caregiver',
  'teacher', 'lecturer', 'researcher', 'scientist',
  'engineer', 'civil-engineer', 'mechanical-engineer', 'electrical-engineer',
  'architect', 'lawyer', 'librarian', 'tutor',
  'biologist', 'chemist', 'physicist', 'mathematician',
  'translator',
  'electrician', 'plumber', 'carpenter', 'mechanic',
  'tailor', 'fashion-designer', 'chef', 'baker',
  'farmer', 'driver', 'cleaner', 'beautician',
  'barber', 'welder', 'painter', 'hairdresser',
  'makeup-artist', 'interior-designer', 'retailer', 'delivery-rider',
  'civil-servant', 'police-officer', 'soldier', 'firefighter',
  'social-worker', 'religious-leader', 'ngo-worker', 'athlete',
  'coach', 'politician', 'judge', 'volunteer',
  'activist',
  'graduate', 'job-seeker', 'homemaker', 'retiree',
  'freelancer', 'remote-worker', 'apprentice', 'intern',
  'parent',
] as const;

export type IdentityValue = (typeof IDENTITY_VALUES)[number];

/** Any stored value: a known slug or a custom `other:<text>` entry. */
export type IdentityTypeValue = IdentityValue | `other:${string}`;

export const CUSTOM_IDENTITY_MAX_LENGTH = 60;

/** i18n key + English fallback for each identity value. */
export const IDENTITY_LABEL_KEYS: Record<IdentityValue, { key: string; fallback: string }> = {
  everyone: { key: 'profile.member', fallback: 'Member' },
  creator: { key: 'profile.creator', fallback: 'Creator' },
  reader: { key: 'profile.reader', fallback: 'Reader' },
  writer: { key: 'profile.writer', fallback: 'Writer' },
  artist: { key: 'profile.artist', fallback: 'Artist' },
  professional: { key: 'profile.professional', fallback: 'Professional' },
  student: { key: 'profile.student', fallback: 'Student' },
  builder: { key: 'profile.builder', fallback: 'Builder' },
  hobbyist: { key: 'profile.hobbyist', fallback: 'Hobbyist' },
  community: { key: 'profile.community', fallback: 'Community' },
  other: { key: 'profile.otherIdentity', fallback: 'Other' },
  'photographer': { key: 'profile.identityRole.photographer', fallback: "Photographer" },
  'videographer': { key: 'profile.identityRole.videographer', fallback: "Videographer" },
  'musician': { key: 'profile.identityRole.musician', fallback: "Musician" },
  'singer': { key: 'profile.identityRole.singer', fallback: "Singer" },
  'actor': { key: 'profile.identityRole.actor', fallback: "Actor" },
  'filmmaker': { key: 'profile.identityRole.filmmaker', fallback: "Filmmaker" },
  'graphic-designer': { key: 'profile.identityRole.graphicDesigner', fallback: "Graphic designer" },
  'illustrator': { key: 'profile.identityRole.illustrator', fallback: "Illustrator" },
  'animator': { key: 'profile.identityRole.animator', fallback: "Animator" },
  'content-creator': { key: 'profile.identityRole.contentCreator', fallback: "Content creator" },
  'streamer': { key: 'profile.identityRole.streamer', fallback: "Streamer" },
  'podcaster': { key: 'profile.identityRole.podcaster', fallback: "Podcaster" },
  'journalist': { key: 'profile.identityRole.journalist', fallback: "Journalist" },
  'editor': { key: 'profile.identityRole.editor', fallback: "Editor" },
  'copywriter': { key: 'profile.identityRole.copywriter', fallback: "Copywriter" },
  'poet': { key: 'profile.identityRole.poet', fallback: "Poet" },
  'novelist': { key: 'profile.identityRole.novelist', fallback: "Novelist" },
  'dancer': { key: 'profile.identityRole.dancer', fallback: "Dancer" },
  'model': { key: 'profile.identityRole.model', fallback: "Model" },
  'dj': { key: 'profile.identityRole.dj', fallback: "DJ" },
  'software-developer': { key: 'profile.identityRole.softwareDeveloper', fallback: "Software developer" },
  'web-developer': { key: 'profile.identityRole.webDeveloper', fallback: "Web developer" },
  'mobile-developer': { key: 'profile.identityRole.mobileDeveloper', fallback: "Mobile developer" },
  'data-analyst': { key: 'profile.identityRole.dataAnalyst', fallback: "Data analyst" },
  'data-scientist': { key: 'profile.identityRole.dataScientist', fallback: "Data scientist" },
  'ai-engineer': { key: 'profile.identityRole.aiEngineer', fallback: "AI engineer" },
  'cybersecurity-specialist': { key: 'profile.identityRole.cybersecuritySpecialist', fallback: "Cybersecurity specialist" },
  'it-support-specialist': { key: 'profile.identityRole.itSupportSpecialist', fallback: "IT support specialist" },
  'product-manager': { key: 'profile.identityRole.productManager', fallback: "Product manager" },
  'ui-ux-designer': { key: 'profile.identityRole.uiUxDesigner', fallback: "UI/UX designer" },
  'devops-engineer': { key: 'profile.identityRole.devopsEngineer', fallback: "DevOps engineer" },
  'game-developer': { key: 'profile.identityRole.gameDeveloper', fallback: "Game developer" },
  'network-engineer': { key: 'profile.identityRole.networkEngineer', fallback: "Network engineer" },
  'qa-engineer': { key: 'profile.identityRole.qaEngineer', fallback: "QA engineer" },
  'technical-writer': { key: 'profile.identityRole.technicalWriter', fallback: "Technical writer" },
  'entrepreneur': { key: 'profile.identityRole.entrepreneur', fallback: "Entrepreneur" },
  'marketer': { key: 'profile.identityRole.marketer', fallback: "Marketer" },
  'salesperson': { key: 'profile.identityRole.salesperson', fallback: "Salesperson" },
  'accountant': { key: 'profile.identityRole.accountant', fallback: "Accountant" },
  'banker': { key: 'profile.identityRole.banker', fallback: "Banker" },
  'consultant': { key: 'profile.identityRole.consultant', fallback: "Consultant" },
  'project-manager': { key: 'profile.identityRole.projectManager', fallback: "Project manager" },
  'human-resources-specialist': { key: 'profile.identityRole.humanResourcesSpecialist', fallback: "Human resources specialist" },
  'real-estate-agent': { key: 'profile.identityRole.realEstateAgent', fallback: "Real estate agent" },
  'trader': { key: 'profile.identityRole.trader', fallback: "Trader" },
  'business-owner': { key: 'profile.identityRole.businessOwner', fallback: "Business owner" },
  'manager': { key: 'profile.identityRole.manager', fallback: "Manager" },
  'customer-support-specialist': { key: 'profile.identityRole.customerSupportSpecialist', fallback: "Customer support specialist" },
  'virtual-assistant': { key: 'profile.identityRole.virtualAssistant', fallback: "Virtual assistant" },
  'financial-advisor': { key: 'profile.identityRole.financialAdvisor', fallback: "Financial advisor" },
  'doctor': { key: 'profile.identityRole.doctor', fallback: "Doctor" },
  'nurse': { key: 'profile.identityRole.nurse', fallback: "Nurse" },
  'pharmacist': { key: 'profile.identityRole.pharmacist', fallback: "Pharmacist" },
  'radiographer': { key: 'profile.identityRole.radiographer', fallback: "Radiographer" },
  'physiotherapist': { key: 'profile.identityRole.physiotherapist', fallback: "Physiotherapist" },
  'dentist': { key: 'profile.identityRole.dentist', fallback: "Dentist" },
  'psychologist': { key: 'profile.identityRole.psychologist', fallback: "Psychologist" },
  'nutritionist': { key: 'profile.identityRole.nutritionist', fallback: "Nutritionist" },
  'fitness-coach': { key: 'profile.identityRole.fitnessCoach', fallback: "Fitness coach" },
  'midwife': { key: 'profile.identityRole.midwife', fallback: "Midwife" },
  'surgeon': { key: 'profile.identityRole.surgeon', fallback: "Surgeon" },
  'medical-laboratory-scientist': { key: 'profile.identityRole.medicalLaboratoryScientist', fallback: "Medical laboratory scientist" },
  'counsellor': { key: 'profile.identityRole.counsellor', fallback: "Counsellor" },
  'veterinarian': { key: 'profile.identityRole.veterinarian', fallback: "Veterinarian" },
  'caregiver': { key: 'profile.identityRole.caregiver', fallback: "Caregiver" },
  'teacher': { key: 'profile.identityRole.teacher', fallback: "Teacher" },
  'lecturer': { key: 'profile.identityRole.lecturer', fallback: "Lecturer" },
  'researcher': { key: 'profile.identityRole.researcher', fallback: "Researcher" },
  'scientist': { key: 'profile.identityRole.scientist', fallback: "Scientist" },
  'engineer': { key: 'profile.identityRole.engineer', fallback: "Engineer" },
  'civil-engineer': { key: 'profile.identityRole.civilEngineer', fallback: "Civil engineer" },
  'mechanical-engineer': { key: 'profile.identityRole.mechanicalEngineer', fallback: "Mechanical engineer" },
  'electrical-engineer': { key: 'profile.identityRole.electricalEngineer', fallback: "Electrical engineer" },
  'architect': { key: 'profile.identityRole.architect', fallback: "Architect" },
  'lawyer': { key: 'profile.identityRole.lawyer', fallback: "Lawyer" },
  'librarian': { key: 'profile.identityRole.librarian', fallback: "Librarian" },
  'tutor': { key: 'profile.identityRole.tutor', fallback: "Tutor" },
  'biologist': { key: 'profile.identityRole.biologist', fallback: "Biologist" },
  'chemist': { key: 'profile.identityRole.chemist', fallback: "Chemist" },
  'physicist': { key: 'profile.identityRole.physicist', fallback: "Physicist" },
  'mathematician': { key: 'profile.identityRole.mathematician', fallback: "Mathematician" },
  'translator': { key: 'profile.identityRole.translator', fallback: "Translator" },
  'electrician': { key: 'profile.identityRole.electrician', fallback: "Electrician" },
  'plumber': { key: 'profile.identityRole.plumber', fallback: "Plumber" },
  'carpenter': { key: 'profile.identityRole.carpenter', fallback: "Carpenter" },
  'mechanic': { key: 'profile.identityRole.mechanic', fallback: "Mechanic" },
  'tailor': { key: 'profile.identityRole.tailor', fallback: "Tailor" },
  'fashion-designer': { key: 'profile.identityRole.fashionDesigner', fallback: "Fashion designer" },
  'chef': { key: 'profile.identityRole.chef', fallback: "Chef" },
  'baker': { key: 'profile.identityRole.baker', fallback: "Baker" },
  'farmer': { key: 'profile.identityRole.farmer', fallback: "Farmer" },
  'driver': { key: 'profile.identityRole.driver', fallback: "Driver" },
  'cleaner': { key: 'profile.identityRole.cleaner', fallback: "Cleaner" },
  'beautician': { key: 'profile.identityRole.beautician', fallback: "Beautician" },
  'barber': { key: 'profile.identityRole.barber', fallback: "Barber" },
  'welder': { key: 'profile.identityRole.welder', fallback: "Welder" },
  'painter': { key: 'profile.identityRole.painter', fallback: "Painter" },
  'hairdresser': { key: 'profile.identityRole.hairdresser', fallback: "Hairdresser" },
  'makeup-artist': { key: 'profile.identityRole.makeupArtist', fallback: "Makeup artist" },
  'interior-designer': { key: 'profile.identityRole.interiorDesigner', fallback: "Interior designer" },
  'retailer': { key: 'profile.identityRole.retailer', fallback: "Retailer" },
  'delivery-rider': { key: 'profile.identityRole.deliveryRider', fallback: "Delivery rider" },
  'civil-servant': { key: 'profile.identityRole.civilServant', fallback: "Civil servant" },
  'police-officer': { key: 'profile.identityRole.policeOfficer', fallback: "Police officer" },
  'soldier': { key: 'profile.identityRole.soldier', fallback: "Soldier" },
  'firefighter': { key: 'profile.identityRole.firefighter', fallback: "Firefighter" },
  'social-worker': { key: 'profile.identityRole.socialWorker', fallback: "Social worker" },
  'religious-leader': { key: 'profile.identityRole.religiousLeader', fallback: "Religious leader" },
  'ngo-worker': { key: 'profile.identityRole.ngoWorker', fallback: "NGO worker" },
  'athlete': { key: 'profile.identityRole.athlete', fallback: "Athlete" },
  'coach': { key: 'profile.identityRole.coach', fallback: "Coach" },
  'politician': { key: 'profile.identityRole.politician', fallback: "Politician" },
  'judge': { key: 'profile.identityRole.judge', fallback: "Judge" },
  'volunteer': { key: 'profile.identityRole.volunteer', fallback: "Volunteer" },
  'activist': { key: 'profile.identityRole.activist', fallback: "Activist" },
  'graduate': { key: 'profile.identityRole.graduate', fallback: "Graduate" },
  'job-seeker': { key: 'profile.identityRole.jobSeeker', fallback: "Job seeker" },
  'homemaker': { key: 'profile.identityRole.homemaker', fallback: "Homemaker" },
  'retiree': { key: 'profile.identityRole.retiree', fallback: "Retiree" },
  'freelancer': { key: 'profile.identityRole.freelancer', fallback: "Freelancer" },
  'remote-worker': { key: 'profile.identityRole.remoteWorker', fallback: "Remote worker" },
  'apprentice': { key: 'profile.identityRole.apprentice', fallback: "Apprentice" },
  'intern': { key: 'profile.identityRole.intern', fallback: "Intern" },
  'parent': { key: 'profile.identityRole.parent', fallback: "Parent" },
};

export interface IdentityGroup {
  id: string;
  key: string;
  fallback: string;
  values: IdentityValue[];
}

/**
 * Display groups for the searchable picker. Every value except the legacy
 * `other` appears in exactly one group; `other` is rendered separately at
 * the end of the list because picking it reveals a custom text input.
 */
export const IDENTITY_GROUPS: IdentityGroup[] = [
  {
    id: 'general',
    key: 'profile.identityGroup.general',
    fallback: "General",
    values: [
      'everyone', 'reader', 'professional', 'hobbyist',
      'community',
    ],
  },
  {
    id: 'creative',
    key: 'profile.identityGroup.creative',
    fallback: "Creative and media",
    values: [
      'creator', 'writer', 'artist', 'photographer',
      'videographer', 'musician', 'singer', 'actor',
      'filmmaker', 'graphic-designer', 'illustrator', 'animator',
      'content-creator', 'streamer', 'podcaster', 'journalist',
      'editor', 'copywriter', 'poet', 'novelist',
      'dancer', 'model', 'dj',
    ],
  },
  {
    id: 'technology',
    key: 'profile.identityGroup.technology',
    fallback: "Technology",
    values: [
      'software-developer', 'web-developer', 'mobile-developer', 'data-analyst',
      'data-scientist', 'ai-engineer', 'cybersecurity-specialist', 'it-support-specialist',
      'product-manager', 'ui-ux-designer', 'devops-engineer', 'game-developer',
      'network-engineer', 'qa-engineer', 'technical-writer',
    ],
  },
  {
    id: 'business',
    key: 'profile.identityGroup.business',
    fallback: "Business and finance",
    values: [
      'entrepreneur', 'marketer', 'salesperson', 'accountant',
      'banker', 'consultant', 'project-manager', 'human-resources-specialist',
      'real-estate-agent', 'trader', 'business-owner', 'manager',
      'customer-support-specialist', 'virtual-assistant', 'financial-advisor',
    ],
  },
  {
    id: 'health',
    key: 'profile.identityGroup.health',
    fallback: "Health",
    values: [
      'doctor', 'nurse', 'pharmacist', 'radiographer',
      'physiotherapist', 'dentist', 'psychologist', 'nutritionist',
      'fitness-coach', 'midwife', 'surgeon', 'medical-laboratory-scientist',
      'counsellor', 'veterinarian', 'caregiver',
    ],
  },
  {
    id: 'education',
    key: 'profile.identityGroup.education',
    fallback: "Education and science",
    values: [
      'teacher', 'lecturer', 'researcher', 'scientist',
      'engineer', 'civil-engineer', 'mechanical-engineer', 'electrical-engineer',
      'architect', 'lawyer', 'librarian', 'tutor',
      'biologist', 'chemist', 'physicist', 'mathematician',
      'translator',
    ],
  },
  {
    id: 'trades',
    key: 'profile.identityGroup.trades',
    fallback: "Trades and services",
    values: [
      'builder', 'electrician', 'plumber', 'carpenter',
      'mechanic', 'tailor', 'fashion-designer', 'chef',
      'baker', 'farmer', 'driver', 'cleaner',
      'beautician', 'barber', 'welder', 'painter',
      'hairdresser', 'makeup-artist', 'interior-designer', 'retailer',
      'delivery-rider',
    ],
  },
  {
    id: 'public',
    key: 'profile.identityGroup.public',
    fallback: "Public and community",
    values: [
      'civil-servant', 'police-officer', 'soldier', 'firefighter',
      'social-worker', 'religious-leader', 'ngo-worker', 'athlete',
      'coach', 'politician', 'judge', 'volunteer',
      'activist',
    ],
  },
  {
    id: 'life',
    key: 'profile.identityGroup.life',
    fallback: "Life stages",
    values: [
      'student', 'graduate', 'job-seeker', 'homemaker',
      'retiree', 'freelancer', 'remote-worker', 'apprentice',
      'intern', 'parent',
    ],
  },
];

type Translate = (key: string, fallback?: string) => string;

/** The custom text of an `other:<text>` value, or null if not custom. */
export function parseCustomIdentity(value: string | null | undefined): string | null {
  if (!value || !value.startsWith('other:')) return null;
  const text = value.slice('other:'.length).trim();
  return text ? text : null;
}

export function isCustomIdentity(value: string | null | undefined): boolean {
  return parseCustomIdentity(value) !== null;
}

/**
 * Build a stored custom value from typed text: trimmed, max 60 chars, no
 * control characters. Returns null when nothing usable was typed.
 */
export function makeCustomIdentity(text: string): string | null {
  const cleaned = text.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, CUSTOM_IDENTITY_MAX_LENGTH).trim();
  return cleaned ? `other:${cleaned}` : null;
}

export function identityLabel(
  value: string | null | undefined,
  t: Translate,
): string | null {
  if (!value) return null;
  const custom = parseCustomIdentity(value);
  if (custom) return custom;
  const entry = IDENTITY_LABEL_KEYS[value as IdentityValue];
  // Unknown legacy values display as stored instead of disappearing.
  return entry ? t(entry.key, entry.fallback) : value;
}

export function identityGroupLabel(group: IdentityGroup, t: Translate): string {
  return t(group.key, group.fallback);
}

function normalizeSearch(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[-_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Groups filtered by a search query. Matches the translated label, the
 * English label, the slug and the group name, so "radio", "nurse" or
 * "health" all find the right rows in any language. Empty query returns
 * every group untouched.
 */
export function filterIdentityGroups(query: string, t: Translate): IdentityGroup[] {
  const tokens = normalizeSearch(query).split(' ').filter(Boolean);
  if (tokens.length === 0) return IDENTITY_GROUPS;
  const result: IdentityGroup[] = [];
  for (const group of IDENTITY_GROUPS) {
    const groupText = normalizeSearch(`${identityGroupLabel(group, t)} ${group.fallback} ${group.id}`);
    const values = group.values.filter((value) => {
      const entry = IDENTITY_LABEL_KEYS[value];
      const haystack = normalizeSearch(
        `${t(entry.key, entry.fallback)} ${entry.fallback} ${value} ${groupText}`,
      );
      return tokens.every((token) => haystack.includes(token));
    });
    if (values.length > 0) result.push({ ...group, values });
  }
  return result;
}

/** Whether the separate Other row should show for this search query. */
export function identityOtherMatches(query: string, t: Translate): boolean {
  const tokens = normalizeSearch(query).split(' ').filter(Boolean);
  if (tokens.length === 0) return true;
  const entry = IDENTITY_LABEL_KEYS.other;
  const haystack = normalizeSearch(`${t(entry.key, entry.fallback)} ${entry.fallback} other custom`);
  return tokens.every((token) => haystack.includes(token));
}
