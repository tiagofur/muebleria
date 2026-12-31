import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { parseAuthoringResolveResponse } from './sketchupAuthoringResolve';

const contract = JSON.parse(
  readFileSync(new URL('../../../contracts/withheldAuthoringResolve.contract.json', import.meta.url), 'utf8'),
);

describe('#454 resolve de autoría sin la receta', () => {
  it('cumple el mismo contrato y no trae uniones ni perforaciones', () => {
    const parsed = parseAuthoringResolveResponse(contract.response, contract.request);
    if (parsed.status !== 'accepted') throw new Error(parsed.status);
    expect(parsed.resolved.layout.components).toHaveLength(7);
    expect(parsed.resolved.machining.operations).toEqual([]);
    expect(parsed.normalizedSnapshot.relationships).toEqual([]);
  });
});
