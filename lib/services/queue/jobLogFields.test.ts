import { jobLogFields } from './jobLogFields'

describe('jobLogFields', () => {
  it('returns the job name and id without its data', () => {
    expect(
      jobLogFields({
        id: 'job-1',
        name: 'DeleteStatusJob',
        data: { statusId: 'secret' }
      })
    ).toEqual({ jobName: 'DeleteStatusJob', jobId: 'job-1' })
  })

  it('leaves out fields that are missing or not strings', () => {
    expect(jobLogFields({ name: 'ProcessFitnessFileJob', id: 7 })).toEqual({
      jobName: 'ProcessFitnessFileJob'
    })
    expect(jobLogFields({ name: '', id: '' })).toEqual({})
    expect(jobLogFields(null)).toEqual({})
    expect(jobLogFields('DeleteStatusJob')).toEqual({})
  })
})
