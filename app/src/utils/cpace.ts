/**
 * Re-exports CPace PAKE (CPACE-RISTR255-SHA512) primitives from `@givelotus/sync-pairing`.
 */
export {
  bytesEqual,
  calculateGenerator,
  confirmationTag,
  deriveIsk,
  generatorString,
  lvCat,
  prependLen,
  sampleScalar,
  scalarMult,
  scalarMultVfy,
  transcriptIr,
  type CpacePoint,
} from '@givelotus/sync-pairing'
