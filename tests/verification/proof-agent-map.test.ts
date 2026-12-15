/**
 * runProofAgent must verify against the stored map, never against the frame
 * itself, and the model cannot attest 'pass' for a failed proof.
 * The Anthropic client is mocked with a scripted tool-use sequence.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

type Msg = { role: string; content: unknown };

// Scripted "model": read_sensor -> verify_spatial_proof -> write_attestation(pass) -> end_turn.
vi.mock('@anthropic-ai/sdk', () => {
  class FakeAnthropic {
    messages = {
      create: async ({ messages }: { messages: Msg[] }) => {
        const toolResults = messages
          .filter(m => m.role === 'user' && Array.isArray(m.content))
          .flatMap(m => m.content as { content: string }[])
          .map(r => JSON.parse(r.content) as Record<string, unknown>);
        const step = toolResults.length;
        const last = toolResults[step - 1] ?? {};
        const use = (name: string, input: unknown) => ({
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: `t${step}`, name, input }],
        });
        if (step === 0) return use('read_sensor', { sensor_id: 'cam' });
        if (step === 1) return use('verify_spatial_proof', { frame_id: last['frame_id'], expected_location: 'dock' });
        if (step === 2) {
          // A careless/compromised model always claims 'pass'.
          return use('write_attestation', { proof_id: last['proof_id'], status: 'pass', metadata: { composite: 0.99 } });
        }
        return { stop_reason: 'end_turn', content: [{ type: 'text', text: 'done' }] };
      },
    };
  }
  return { default: FakeAnthropic };
});

const { runProofAgent } = await import('../../src/agent/proof-agent.js');
const { buildRoomScene, captureFrame, poseAt, TEST_INTRINSICS } = await import('../helpers/synthetic-scene.js');

const SECRET = 'proof-agent-map-test-secret-0123456789ab';

describe('runProofAgent with a reference map', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'gs-agent-'));
    return () => rmSync(dir, { recursive: true, force: true });
  });

  const room = buildRoomScene(1);
  const truePose = poseAt(0.3, 0, 0.5);
  const sensorReader = async () => captureFrame(room, truePose, SECRET, 31);

  it('no map: attestation is fail even though the model said pass', async () => {
    const res = await runProofAgent({
      robotId: 'r', hmacSecret: SECRET, sensorReader, expectedPose: truePose,
      auditLogPath: path.join(dir, 'a.ndjson'), apiKey: 'test', persistDir: dir,
    });
    expect(res.status).toBe('fail');
    expect(res.confidence).toBe(0);
    expect(JSON.parse(readFileSync(res.auditTrailPath, 'utf8').trim()).status).toBe('fail');
  });

  it('map + true pose: pass, confidence is the proof composite (not the model value)', async () => {
    const res = await runProofAgent({
      robotId: 'r', hmacSecret: SECRET, sensorReader, expectedPose: truePose,
      referenceMap: room, intrinsics: TEST_INTRINSICS, lpips: false,
      auditLogPath: path.join(dir, 'b.ndjson'), apiKey: 'test', persistDir: dir,
    });
    expect(res.status).toBe('pass');
    expect(res.confidence).toBeGreaterThan(0.75);
    expect(res.confidence).not.toBe(0.99);
  });

  it('map + wrong claimed pose: fail', async () => {
    const res = await runProofAgent({
      robotId: 'r', hmacSecret: SECRET, sensorReader, expectedPose: poseAt(2.3, 0, 0.5),
      referenceMap: room, intrinsics: TEST_INTRINSICS, lpips: false,
      auditLogPath: path.join(dir, 'c.ndjson'), apiKey: 'test', persistDir: dir,
    });
    expect(res.status).toBe('fail');
    expect(res.confidence).toBeLessThan(0.75);
  });
});
