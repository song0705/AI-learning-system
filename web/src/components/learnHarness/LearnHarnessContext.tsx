import React, { createContext, useContext } from 'react';
import type { ParsedLearnPlan, PersistedQuestionAnswer } from '../../utils/learnHarness';

export interface LearnHarnessContextValue {
  messageId?: string;
  questionAnswers: Record<string, PersistedQuestionAnswer>;
  learningPlan: ParsedLearnPlan | null;
  isStreaming: boolean;
  onSubmitAnswer?: (
    questionKey: string,
    answer: PersistedQuestionAnswer,
    followupText?: string
  ) => Promise<void> | void;
  onPracticeAction?: (
    questionKey: string,
    followupText: string,
    concludeAnswer?: PersistedQuestionAnswer
  ) => Promise<void> | void;
  onFocusPlanNode?: (node: { id: string; title: string }) => void;
}

const DEFAULT_VALUE: LearnHarnessContextValue = {
  questionAnswers: {},
  learningPlan: null,
  isStreaming: false,
};

const LearnHarnessContext = createContext<LearnHarnessContextValue>(DEFAULT_VALUE);

export const LearnHarnessProvider: React.FC<{
  value: LearnHarnessContextValue;
  children: React.ReactNode;
}> = ({ value, children }) => (
  <LearnHarnessContext.Provider value={value}>{children}</LearnHarnessContext.Provider>
);

export function useLearnHarness(): LearnHarnessContextValue {
  return useContext(LearnHarnessContext);
}
