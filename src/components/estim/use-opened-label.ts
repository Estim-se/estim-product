import { useContext } from 'react';
import { featurePartVisible } from '@/lib/feature-flag';
import { WorkspaceContext } from './workspace-context';

/**
 * LOOK_FIXES part opened_label (plan item 16): the customer's decision instead of "Öppnad" beside a quote. Off where
 * no workspace is mounted (the customer overview is also rendered on its own).
 */
export const useOpenedLabel = (): boolean => featurePartVisible(useContext(WorkspaceContext), 'LOOK_FIXES', 'opened_label');
