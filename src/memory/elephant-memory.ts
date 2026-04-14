/**
 * Elephant Memory Bridge — MnemoPay persistent memory for GridStamp
 *
 * GridStamp has a rodent hippocampus model (short/mid/long-term spatial).
 * The elephant memory layer wraps around it:
 *
 *   Layer 1 (Perception): Consolidation events from spatial memory
 *   Layer 2 (Encoding):   Semantic embeddings via MnemoPay recall engine
 *   Layer 3 (Executive):  Agent FICO scoring + RL feedback loop
 *
 * Every consolidation, tier change, settlement, and spoofing incident
 * is persisted to MnemoPay for cross-session recall, fleet-wide
 * behavioral analysis, and insurance dispute evidence.
 */
import type { ConsolidationEvent } from '../types/index.js';

// MnemoPay types (dynamic import to avoid hard coupling)
interface MnemoPaySDK {
  remember(content: string, metadata?: Record<string, unknown>): unknown;
  recall(query: string, options?: Record<string, unknown>): Promise<Array<{ content: string; score: number; id: string }>>;
  rlFeedback(ids: string[], reward: number, alpha?: number): Promise<void>;
  getAgentFICO?(): { score: number; tier: string };
}

export interface ElephantMemoryConfig {
  /** Robot identifier */
  robotId: string;
  /** MnemoPay SDK instance (from MnemoPay.quick() or MnemoPay.create()) */
  mnemopay: MnemoPaySDK;
  /** Tags added to all memories for this robot */
  defaultTags?: string[];
}

export class ElephantMemory {
  private readonly robotId: string;
  private readonly sdk: MnemoPaySDK;
  private readonly tags: string[];
  private recentMemoryIds: string[] = [];

  constructor(config: ElephantMemoryConfig) {
    this.robotId = config.robotId;
    this.sdk = config.mnemopay;
    this.tags = config.defaultTags ?? ['gridstamp', 'robot'];
  }

  // ── Layer 1: Perception (capture behavioral events) ──────

  /** Record a memory consolidation event (short→mid or mid→long) */
  async onConsolidation(event: ConsolidationEvent): Promise<void> {
    const content = [
      `Robot ${this.robotId} memory consolidation: ${event.from}→${event.to}.`,
      `${event.entryCount} entries, ${event.compressionRatio.toFixed(1)}x compression.`,
    ].join(' ');

    this.sdk.remember(content, {
      tags: [...this.tags, 'consolidation', event.from, event.to],
      importance: 0.3,
      source: 'gridstamp-memory',
    });
  }

  /** Record a trust tier change */
  async onTierChange(
    previousTier: string,
    newTier: string,
    points: number,
    reason: string,
  ): Promise<void> {
    const direction = points > 0 ? 'promoted' : 'demoted';
    const content = [
      `Robot ${this.robotId} ${direction}: ${previousTier}→${newTier}.`,
      `Points: ${points}. Reason: ${reason}.`,
    ].join(' ');

    this.sdk.remember(content, {
      tags: [...this.tags, 'tier-change', direction, newTier.toLowerCase()],
      importance: 0.8,
      source: 'gridstamp-trust',
    });
  }

  /** Record a spatial verification result */
  async onVerification(passed: boolean, score: number, location?: string): Promise<void> {
    const content = [
      `Robot ${this.robotId} spatial verification: ${passed ? 'PASSED' : 'FAILED'}.`,
      `Score: ${score.toFixed(3)}.`,
      location ? `Location: ${location}.` : '',
    ].filter(Boolean).join(' ');

    this.sdk.remember(content, {
      tags: [...this.tags, 'verification', passed ? 'passed' : 'failed'],
      importance: passed ? 0.4 : 0.9,
      source: 'gridstamp-verification',
    });
  }

  /** Record a settlement */
  async onSettlement(
    amount: number,
    currency: string,
    payeeId: string,
    status: string,
  ): Promise<void> {
    const content = [
      `Robot ${this.robotId} settlement: ${amount} ${currency} to ${payeeId}.`,
      `Status: ${status}.`,
    ].join(' ');

    this.sdk.remember(content, {
      tags: [...this.tags, 'settlement', status],
      importance: 0.6,
      source: 'gridstamp-payment',
    });
  }

  /** Record a spoofing incident */
  async onSpoofingDetected(threatType: string, severity: string, details: string): Promise<void> {
    const content = [
      `Robot ${this.robotId} SPOOFING DETECTED: ${threatType} (${severity}).`,
      details,
    ].join(' ');

    this.sdk.remember(content, {
      tags: [...this.tags, 'spoofing', threatType, severity],
      importance: 1.0,
      source: 'gridstamp-antispoofing',
    });
  }

  // ── Layer 2: Encoding (semantic recall) ──────────────────

  /** Recall relevant operational history for this robot */
  async recallHistory(query: string, limit = 10): Promise<Array<{ content: string; score: number; id: string }>> {
    const robotQuery = `Robot ${this.robotId}: ${query}`;
    const results = await this.sdk.recall(robotQuery, { limit });
    this.recentMemoryIds = results.map(r => r.id);
    return results;
  }

  /** Recall fleet-wide patterns (not filtered by robotId) */
  async recallFleetPatterns(query: string, limit = 10): Promise<Array<{ content: string; score: number; id: string }>> {
    return this.sdk.recall(query, { limit });
  }

  // ── Layer 3: Executive Monitor (FICO + RL) ──────────────

  /** Get Agent FICO score for this robot (if available) */
  getFICOScore(): { score: number; tier: string } | null {
    if (!this.sdk.getAgentFICO) return null;
    return this.sdk.getAgentFICO();
  }

  /** Reinforce recent memories based on outcome quality */
  async reinforce(reward: number, alpha = 0.1): Promise<void> {
    if (this.recentMemoryIds.length === 0) return;
    await this.sdk.rlFeedback(this.recentMemoryIds, reward, alpha);
  }

  /** Reinforce specific memories */
  async reinforceMemories(ids: string[], reward: number, alpha = 0.1): Promise<void> {
    await this.sdk.rlFeedback(ids, reward, alpha);
  }
}
