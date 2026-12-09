import { cloudIdentity } from './identity';

describe('cloudIdentity', () => {
  it('keeps the same owner when a person signs in again', () => {
    expect(cloudIdentity('person-1')).toEqual(cloudIdentity('person-1'));
  });
  it('does not combine ownership across different provider subjects', () => {
    expect(cloudIdentity('person-1').tenantRef)
      .not.toBe(cloudIdentity('person-2').tenantRef);
  });
  it('rejects missing subjects rather than issuing a shared identity', () => {
    expect(() => cloudIdentity('')).toThrow();
    expect(() => cloudIdentity('   ')).toThrow();
  });
});
