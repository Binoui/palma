import fs from "node:fs";
import path from "node:path";
import {
  packInsignePoseV2,
  type AccountId,
  type CreateSubmissionInput,
  type PackId,
  type SignLanguageCode,
} from "@palma/core";
import { PalmaDb } from "./db.js";

const DEFAULT_POSES_DIR = "/home/binoui/Projects/insigne-pose-lab/poses";
const EXCLUDED_GLOSSES = new Set(["light 2x spots + no sun"]);
const SEED_CONTRIBUTOR_ID = "seed_lingualibre" as AccountId;

interface StarterConcept {
  language: SignLanguageCode;
  word: string;
  sense: string;
  pack: PackId;
  tier: 1 | 2;
}

export const STARTER_CONCEPTS: readonly StarterConcept[] = [
  // LSF (fsl) - Greetings (8)
  { language: "fsl", word: "bonjour", sense: "Daytime greeting (hello)", pack: "greetings", tier: 1 },
  { language: "fsl", word: "au revoir", sense: "Polite farewell when leaving", pack: "greetings", tier: 1 },
  { language: "fsl", word: "merci", sense: "Expression of gratitude", pack: "greetings", tier: 1 },
  { language: "fsl", word: "s'il vous plait", sense: "Polite request (please)", pack: "greetings", tier: 1 },
  { language: "fsl", word: "oui", sense: "Affirmative answer", pack: "greetings", tier: 1 },
  { language: "fsl", word: "non", sense: "Negative answer", pack: "greetings", tier: 1 },
  { language: "fsl", word: "pardon", sense: "Apology or excuse me", pack: "greetings", tier: 1 },
  { language: "fsl", word: "bonsoir", sense: "Evening greeting", pack: "greetings", tier: 2 },

  // LSF (fsl) - Everyday (12)
  { language: "fsl", word: "acheter", sense: "To buy something with money", pack: "everyday", tier: 1 },
  { language: "fsl", word: "livre", sense: "Printed or bound book", pack: "everyday", tier: 1 },
  { language: "fsl", word: "lire", sense: "To read written text", pack: "everyday", tier: 1 },
  { language: "fsl", word: "encore", sense: "Again or one more time", pack: "everyday", tier: 1 },
  { language: "fsl", word: "aider", sense: "To assist or help someone", pack: "everyday", tier: 1 },
  { language: "fsl", word: "comprendre", sense: "To understand a meaning", pack: "everyday", tier: 1 },
  { language: "fsl", word: "apprendre", sense: "To learn a skill or sign", pack: "everyday", tier: 1 },
  { language: "fsl", word: "travailler", sense: "To do paid or daily work", pack: "everyday", tier: 1 },
  { language: "fsl", word: "commande", sense: "Order placed for an item or service", pack: "everyday", tier: 2 },
  { language: "fsl", word: "adresse mail", sense: "Electronic mail address", pack: "everyday", tier: 2 },
  { language: "fsl", word: "musique", sense: "Art of sound and melody", pack: "everyday", tier: 2 },
  { language: "fsl", word: "ami", sense: "Close friend", pack: "everyday", tier: 2 },

  // LSF (fsl) - Food (7)
  { language: "fsl", word: "manger", sense: "To eat food", pack: "food", tier: 1 },
  { language: "fsl", word: "boire", sense: "To drink liquid", pack: "food", tier: 1 },
  { language: "fsl", word: "eau", sense: "Drinking water", pack: "food", tier: 1 },
  { language: "fsl", word: "pain", sense: "Baked bread", pack: "food", tier: 1 },
  { language: "fsl", word: "café", sense: "Brewed coffee drink", pack: "food", tier: 2 },
  { language: "fsl", word: "pomme", sense: "Orchard fruit (apple)", pack: "food", tier: 2 },
  { language: "fsl", word: "couscous", sense: "North African semolina dish", pack: "food", tier: 2 },

  // LSF (fsl) - Places (8)
  { language: "fsl", word: "bibliothèque", sense: "Public or school library", pack: "places", tier: 1 },
  { language: "fsl", word: "maison", sense: "Home or house", pack: "places", tier: 1 },
  { language: "fsl", word: "école", sense: "School for learning", pack: "places", tier: 1 },
  { language: "fsl", word: "hôpital", sense: "Hospital or medical center", pack: "places", tier: 1 },
  { language: "fsl", word: "gare", sense: "Train station", pack: "places", tier: 2 },
  { language: "fsl", word: "accueil", sense: "Reception desk or welcome area", pack: "places", tier: 2 },
  { language: "fsl", word: "bibliobus", sense: "Mobile library bus", pack: "places", tier: 2 },
  { language: "fsl", word: "prolongation d'emprunt", sense: "Extending a library book loan", pack: "places", tier: 2 },

  // LSF (fsl) - Questions (5)
  { language: "fsl", word: "pourquoi", sense: "Asking for a reason (why)", pack: "questions", tier: 1 },
  { language: "fsl", word: "où", sense: "Asking for a location (where)", pack: "questions", tier: 1 },
  { language: "fsl", word: "quand", sense: "Asking for a time (when)", pack: "questions", tier: 1 },
  { language: "fsl", word: "comment", sense: "Asking for manner or method (how)", pack: "questions", tier: 1 },
  { language: "fsl", word: "qui", sense: "Asking for a person (who)", pack: "questions", tier: 1 },

  // ASL (ase) - Greetings (8)
  { language: "ase", word: "hello", sense: "Standard greeting", pack: "greetings", tier: 1 },
  { language: "ase", word: "goodbye", sense: "Farewell when leaving", pack: "greetings", tier: 1 },
  { language: "ase", word: "thank you", sense: "Expression of gratitude", pack: "greetings", tier: 1 },
  { language: "ase", word: "please", sense: "Polite request", pack: "greetings", tier: 1 },
  { language: "ase", word: "yes", sense: "Affirmative answer", pack: "greetings", tier: 1 },
  { language: "ase", word: "no", sense: "Negative answer", pack: "greetings", tier: 1 },
  { language: "ase", word: "sorry", sense: "Expression of apology", pack: "greetings", tier: 1 },
  { language: "ase", word: "welcome", sense: "Warm greeting on arrival", pack: "greetings", tier: 2 },

  // ASL (ase) - Everyday (10)
  { language: "ase", word: "help", sense: "To assist someone", pack: "everyday", tier: 1 },
  { language: "ase", word: "understand", sense: "To grasp a meaning", pack: "everyday", tier: 1 },
  { language: "ase", word: "learn", sense: "To acquire knowledge", pack: "everyday", tier: 1 },
  { language: "ase", word: "book", sense: "Printed or bound book", pack: "everyday", tier: 1 },
  { language: "ase", word: "read", sense: "To read written text", pack: "everyday", tier: 1 },
  { language: "ase", word: "work", sense: "Job or daily task", pack: "everyday", tier: 1 },
  { language: "ase", word: "friend", sense: "Close companion", pack: "everyday", tier: 1 },
  { language: "ase", word: "again", sense: "One more time", pack: "everyday", tier: 2 },
  { language: "ase", word: "buy", sense: "To purchase with money", pack: "everyday", tier: 2 },
  { language: "ase", word: "music", sense: "Art of sound and melody", pack: "everyday", tier: 2 },

  // ASL (ase) - Food (8)
  { language: "ase", word: "eat", sense: "To consume food", pack: "food", tier: 1 },
  { language: "ase", word: "drink", sense: "To consume liquid", pack: "food", tier: 1 },
  { language: "ase", word: "water", sense: "Drinking water", pack: "food", tier: 1 },
  { language: "ase", word: "bread", sense: "Baked bread", pack: "food", tier: 1 },
  { language: "ase", word: "coffee", sense: "Brewed coffee drink", pack: "food", tier: 2 },
  { language: "ase", word: "apple", sense: "Orchard fruit (apple)", pack: "food", tier: 2 },
  { language: "ase", word: "hungry", sense: "Needing food", pack: "food", tier: 2 },
  { language: "ase", word: "tea", sense: "Steeped tea drink", pack: "food", tier: 2 },

  // ASL (ase) - Places (8)
  { language: "ase", word: "home", sense: "Place where one lives", pack: "places", tier: 1 },
  { language: "ase", word: "school", sense: "Place of learning", pack: "places", tier: 1 },
  { language: "ase", word: "library", sense: "Public or school library", pack: "places", tier: 1 },
  { language: "ase", word: "hospital", sense: "Medical care center", pack: "places", tier: 1 },
  { language: "ase", word: "store", sense: "Shop for buying goods", pack: "places", tier: 2 },
  { language: "ase", word: "park", sense: "Public green space", pack: "places", tier: 2 },
  { language: "ase", word: "station", sense: "Transit or train station", pack: "places", tier: 2 },
  { language: "ase", word: "office", sense: "Workplace room or building", pack: "places", tier: 2 },

  // ASL (ase) - Questions (6)
  { language: "ase", word: "why", sense: "Asking for a reason", pack: "questions", tier: 1 },
  { language: "ase", word: "where", sense: "Asking for a location", pack: "questions", tier: 1 },
  { language: "ase", word: "when", sense: "Asking for a time", pack: "questions", tier: 1 },
  { language: "ase", word: "how", sense: "Asking for manner or method", pack: "questions", tier: 1 },
  { language: "ase", word: "who", sense: "Asking for a person", pack: "questions", tier: 1 },
  { language: "ase", word: "what", sense: "Asking for an object or action", pack: "questions", tier: 1 },
];

function walkPoseJson(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkPoseJson(full));
    else if (entry.name.endsWith(".pose.json")) out.push(full);
  }
  return out.sort();
}

export function seedStarterPrompts(db: PalmaDb): { inserted: number; existing: number } {
  let inserted = 0;
  let existing = 0;
  for (const concept of STARTER_CONCEPTS) {
    const res = db.seedPrompt(concept);
    if (res.created) inserted++;
    else existing++;
  }
  return { inserted, existing };
}

/** Seed files store the extractor as `{ name, version }`; attribution needs a readable string. */
function formatExtractor(raw: unknown): string {
  if (typeof raw === "string" && raw.trim()) return raw.trim();
  if (raw && typeof raw === "object") {
    const { name, version } = raw as { name?: unknown; version?: unknown };
    if (typeof name === "string" && name) return typeof version === "string" && version ? `${name}@${version}` : name;
  }
  return "mediapipe-holistic";
}

export function seedCc0LinguaLibre(
  db: PalmaDb,
  posesDir = DEFAULT_POSES_DIR,
): { inserted: number; existing: number; skipped: number; promptsInserted: number } {
  const prompts = seedStarterPrompts(db);
  let inserted = 0;
  let existing = 0;
  let skipped = 0;
  for (const filePath of walkPoseJson(posesDir)) {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    const license = String(raw?.source?.license ?? "");
    const gloss = String(raw?.gloss ?? "").trim();
    if (!license.includes("CC0") || !gloss || EXCLUDED_GLOSSES.has(gloss.toLowerCase())) {
      skipped++;
      continue;
    }

    const clip = packInsignePoseV2(raw);
    const input: CreateSubmissionInput = {
      language: "fsl",
      word: gloss,
      sense: "",
      pack: null,
      region: null,
      license: "CC0-1.0",
      attribution: {
        author: String(raw?.source?.author ?? "Lingua Libre contributor"),
        sourceUrl: typeof raw?.source?.url === "string" ? raw.source.url : null,
        sourceRevision: typeof raw?.source?.sha1 === "string" ? raw.source.sha1 : null,
        extractor: formatExtractor(raw?.extractor),
      },
      consent: {
        confirmedAdult: true,
        understandsPoseNotAnonymous: true,
        acceptedOpenLicense: true,
        recordedAt:
          typeof raw?.source?.uploaded === "string"
            ? `${raw.source.uploaded}T00:00:00.000Z`
            : new Date().toISOString(),
      },
      clip,
    };

    const sourceKey = `cc0:${raw?.source?.sha1 ?? path.basename(filePath)}`;
    const res = db.createSubmission(input, { contributorId: SEED_CONTRIBUTOR_ID, sourceKey });
    if (res.created) inserted++;
    else existing++;
  }
  return { inserted, existing, skipped, promptsInserted: prompts.inserted };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const root = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../..");
  const dbPath = process.env.PALMA_DB ?? path.join(root, "data", "palma.sqlite");
  const posesDir = process.env.PALMA_SEED_DIR ?? DEFAULT_POSES_DIR;
  const db = new PalmaDb(dbPath);
  const res = seedCc0LinguaLibre(db, posesDir);
  const entries = db.listEntries({});
  const prompts = db.getPromptQueue({ limit: 100 });
  db.close();
  console.log(
    `Seeded ${res.promptsInserted} starter prompts and ${res.inserted} new CC0 pose clips (${res.existing} already present, ${res.skipped} skipped). Playable entries: ${entries.length}, total prompts: ${prompts.length}.`,
  );
}
