export interface RecipeSummary {
  id: number;
  title: string;
  shortTitle: string;
  author: string | null;
  sourceSite: string | null;
  kind: string;
  totalMinutes: number | null;
  yieldText: string | null;
  effort: string | null;
  rating: number | null;
  timesCooked: number;
  role: string;
  feedbackCount: number;
  adjustedSummary?: string | null;
}

export interface AdjustedIngredient {
  position: number;
  rawText: string;
  quantity: number | null;
  unit: string | null;
  prep: string | null;
  optional: boolean;
  ingredientId: number | null;
  canonicalName: string | null;
  aisle: string | null;
  isStaple: boolean;
  preferredBrand: string | null;
}

export interface ProjectRecipeAdjustmentHistoryItem {
  prompt: string;
  summary: string;
  createdAt: string;
}

export interface ProjectRecipeAdjustment {
  summary: string;
  yieldText: string | null;
  totalMinutes: number | null;
  ingredients: AdjustedIngredient[];
  instructions: InstructionSection[];
  stepTimers: StepTimerAnnotation[];
  history: ProjectRecipeAdjustmentHistoryItem[];
  updatedAt: string;
}

export interface RecipeOriginalSnapshot {
  yieldText: string | null;
  totalMinutes: number | null;
  ingredients: RecipeIngredientRow[];
  instructions: InstructionSection[];
  stepTimers: StepTimerAnnotation[] | null;
}

export interface InstructionSection {
  heading: string | null;
  steps: string[];
}

export interface StepTimerAnnotation {
  stepIdx: number; // flattened 0-based index across all instruction sections
  match: string;   // exact substring inside step text
  sec: number;     // duration in seconds
  label: string;   // concise timer label
}

export interface RecipeIngredientRow {
  id: number;
  position: number;
  rawText: string;
  quantity: number | null;
  unit: string | null;
  prep: string | null;
  optional: boolean;
  ingredientId: number | null;
  canonicalName: string | null;
  aisle: string | null;
  isStaple: boolean;
  preferredBrand: string | null;
}

export interface RecipeFeedbackItem {
  id: number;
  kind: 'note' | 'tweak' | 'review' | 'log';
  comment: string;
  createdAt: string;
}

export interface RecipeLinkItem {
  recipeId: number;
  title: string;
  author: string | null;
  relation: 'component' | 'accompaniment' | 'variation_of';
  referenceText: string | null;
  totalMinutes: number | null;
}

export interface RecipeDetail extends RecipeSummary {
  description: string | null;
  cuisine: string | null;
  category: string | null;
  sourceUrl: string | null;
  chapter: string | null;
  pages: number[] | null;
  lastCookedAt: string | null;
  ingredients: RecipeIngredientRow[];
  instructions: InstructionSection[];
  sourceNotes: string[];
  stepTimers: StepTimerAnnotation[] | null;
  feedback: RecipeFeedbackItem[];
  links: RecipeLinkItem[];
  adjustment?: ProjectRecipeAdjustment | null;
  originalSnapshot?: RecipeOriginalSnapshot | null;
}

export interface ProjectMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  proposedRecipeIds: number[];
  proposedRecipes?: RecipeSummary[];
  createdAt: string;
}

export interface RecipeChatMessage {
  id: string;
  recipeId: number;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

export interface ProjectItem {
  id: string;
  title: string;
  isActive: boolean;
  startHour: number;
  startMin: number;
  shareToken: string | null;
  recipeIds: number[];
  recipes: RecipeSummary[];
  createdAt: string;
  updatedAt: string;
}

export interface ShoppingLineItem {
  key: string;
  displayQty: string;
  name: string;
  detail?: string;
  isGeneric?: boolean;
  aisle: string;
  isStaple: boolean;
  preferredBrand: string | null;
  checked: boolean;
  customId?: string;
  sources: { recipeId: number; recipeTitle?: string; recipeShort: string; rawText: string }[];
}

export interface ShoppingPayload {
  projectId: string;
  projectTitle: string;
  items: ShoppingLineItem[];
  recipeOrder: { id: number; title: string; shortTitle: string }[];
}

export interface TimesheetTimer {
  label: string;
  sec: number;
}

export interface TimesheetStep {
  id: string;
  offset: number;
  recipeId: number;
  recipeTitle?: string;
  recipeShort: string;
  stepIdx: number;
  title: string;
  desc: string;
  timers: TimesheetTimer[];
}

export interface CookPayload {
  projectId: string;
  projectTitle: string;
  startHour: number;
  startMin: number;
  recipes?: RecipeSummary[];
  steps: TimesheetStep[];
  doneStepIds: string[];
  cached: boolean;
  recipeCount: number;
  recipeIdsHash?: string;
}

export interface KitchenTimer {
  id: string;
  label: string;
  recipeId: number | null;
  stepIdx: number | null;
  totalSec: number;
  endsAt: string | null;
  pausedRemainingSec: number | null;
  status: 'running' | 'paused' | 'done';
}

export interface VettedStore {
  id: string;
  name: string;
  retailerKey?: string;
  onInstacart: boolean;
  distance: 'local' | 'far';
  priceTier: 'value' | 'mid' | 'premium';
  specialty: string;
}

export interface BrandPreference {
  id: string;
  category: string;
  brands: string[];
  notes?: string;
}

export interface ShoppingSettings {
  postalCode: string;
  countryCode: 'US' | 'CA';
  agentHost: 'chatgpt' | 'claude' | 'gemini';
  preferOrganic: boolean;
  organicNotes: string;
  splitPolicy: 'minimize_fees' | 'best_store';
  allowNonInstacartBucket: boolean;
  stores: VettedStore[];
  brandPreferences: BrandPreference[];
}

export interface PlannedCartItem {
  key: string;
  name: string;
  displayQty: string;
  quantity: number | null;
  unit: string | null;
  aisle: string;
  organic: boolean;
  brands: string[];
  note?: string;
}

export interface PlannedCart {
  storeId: string;
  storeName: string;
  retailerKey?: string;
  onInstacart: boolean;
  distance: 'local' | 'far';
  priceTier: 'value' | 'mid' | 'premium';
  rationale: string;
  items: PlannedCartItem[];
}

export interface CartPlanResponse {
  summary: string;
  carts: PlannedCart[];
  fallback?: boolean;
}
