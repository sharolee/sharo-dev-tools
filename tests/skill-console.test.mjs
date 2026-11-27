/**
 * tests/skill-console.test.mjs — skill-console 服务纯函数单测（node:test）。
 * 覆盖领域映射校验 validateDomainMap 的阻塞/告警口径，与技能领域路由优先级
 * computeState 的 map > frontmatter > 全局 分配逻辑（用内存技能库驱动）。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateDomainMap, computeState } from '../src/main/services/skill-console.ts'

function makeSkill(partial) {
  return {
    dirName: partial.dirName ?? partial.name,
    name: partial.name,
    description: partial.description ?? 'desc',
    skillPath: `/skills/${partial.dirName ?? partial.name}/SKILL.md`,
    frontmatter: partial.frontmatter ?? {},
    content: '',
    fileCount: 1,
    totalBytes: 10,
    topDirs: [],
    isLink: partial.isLink ?? false,
    valid: partial.valid ?? true,
    issue: partial.issue,
    modelInvocable: partial.modelInvocable ?? true,
    domain: null,
    domainSource: null,
  }
}

test('validateDomainMap: 合法映射通过且规范化', () => {
  const skills = [makeSkill({ name: 'alpha', dirName: 'alpha' })]
  const raw = { version: 1, domains: [{ name: 'Dom1', skills: ['alpha'], triggers: ['a', 'b'] }] }
  const result = validateDomainMap(raw, skills, '')
  assert.equal(result.errors.length, 0)
  assert.equal(result.map.domains.length, 1)
  assert.deepEqual(result.map.domains[0].skills, ['alpha'])
  assert.deepEqual(result.map.domains[0].triggers, ['a', 'b'])
})

test('validateDomainMap: 同一技能出现在两个领域 → 阻塞错误', () => {
  const skills = [makeSkill({ name: 'alpha', dirName: 'alpha' })]
  const raw = {
    domains: [
      { name: 'A', skills: ['alpha'] },
      { name: 'B', skills: ['alpha'] },
    ],
  }
  const result = validateDomainMap(raw, skills, '')
  assert.ok(result.errors.some((e) => e.includes('只能属于一个领域')))
})

test('validateDomainMap: 重复领域名（大小写不同）→ 阻塞错误', () => {
  const raw = { domains: [{ name: 'Dup', skills: [] }, { name: 'dup', skills: [] }] }
  const result = validateDomainMap(raw, [], '')
  assert.ok(result.errors.some((e) => e.includes('重复')))
})

test('validateDomainMap: 引用未知技能 → 仅告警不阻塞', () => {
  const raw = { domains: [{ name: 'A', skills: ['ghost'] }] }
  const result = validateDomainMap(raw, [], '')
  assert.equal(result.errors.length, 0)
  assert.ok(result.warnings.some((w) => w.includes('ghost')))
})

test('computeState: map 优先于 frontmatter，未标记为全局', () => {
  const dir = mkdtempSync(join(tmpdir(), 'skill-console-test-'))
  const skillsDir = join(dir, 'skills')
  const alphaDir = join(skillsDir, 'alpha')
  const betaDir = join(skillsDir, 'beta')
  const gammaDir = join(skillsDir, 'gamma')
  for (const d of [skillsDir, alphaDir, betaDir, gammaDir]) mkdirSync(d, { recursive: true })
  writeFileSync(join(alphaDir, 'SKILL.md'), '---\nname: alpha\ndescription: A\n---\nbody')
  writeFileSync(join(betaDir, 'SKILL.md'), '---\nname: beta\ndescription: B\ndomains: [solo]\n---\nbody')
  writeFileSync(join(gammaDir, 'SKILL.md'), '---\nname: gamma\ndescription: G\n---\nbody')
  const mapPath = join(dir, 'domains.json')
  writeFileSync(mapPath, JSON.stringify({ version: 1, domains: [{ name: 'dom-a', skills: ['alpha'] }] }))

  const state = computeState({ skillsDir, mapPath })
  const byName = Object.fromEntries(state.skills.map((s) => [s.name, s]))
  // alpha 由映射 dom-a 认领
  assert.equal(byName.alpha.domain, 'dom-a')
  assert.equal(byName.alpha.domainSource, 'map')
  // gamma 未标记 → 全局
  assert.equal(byName.gamma.domain, null)
  assert.equal(byName.gamma.domainSource, null)
  // 统计口径
  assert.equal(state.stats.byDomain['dom-a'], 1)
  assert.equal(state.stats.eligible, 3)
  assert.equal(state.stats.global, 2)
})
