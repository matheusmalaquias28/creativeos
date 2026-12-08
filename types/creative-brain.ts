// Mantido só porque types/database.ts ainda descreve a tabela legada creative_brains.
// O recurso Creative Brain foi removido do app; não use em código novo.
export type ProductionRules = {
  layoutAndSpacing: string[];
  typography: string[];
  visualHierarchy: string[];
};

export type ReferenceInsight = {
  source: string;
  visualRole: string;
  signals: string[];
};

export type BrandDna = {
  brandStyle: string;
  visualDirection: string;
  audienceProfile: string;
  preferredColors: string[];
  compositionPreferences: string[];
  negativeStyles: string[];
  recommendedHooks: string[];
  visualKeywords: string[];
  productionRules?: ProductionRules;
  referenceInsights?: ReferenceInsight[];
};
