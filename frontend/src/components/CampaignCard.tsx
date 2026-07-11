import { accountUrl } from '../config';
import { CampaignState } from '../contract';
import { formatXlm, percent, relativeTime, shortenAddress } from '../format';

/** The campaign as the contract sees it: goal, progress, deadline, and how it ended. */
export const CampaignCard = ({
  campaign,
  justUpdated,
}: {
  campaign: CampaignState;
  /** Set briefly when an event moves the numbers, so the progress bar can flash. */
  justUpdated: boolean;
}) => {
  const progress = percent(campaign.totalRaised, campaign.goal);
  const remaining = campaign.goal - campaign.totalRaised;

  return (
    <section className="card campaign">
      <div className="campaign__head">
        <div>
          <h1 className="campaign__title">{campaign.title}</h1>
          <p className="campaign__owner">
            by{' '}
            <a href={accountUrl(campaign.owner)} target="_blank" rel="noreferrer">
              {shortenAddress(campaign.owner, 6, 6)}
            </a>
          </p>
        </div>
        <Status campaign={campaign} />
      </div>

      <div className="progress" aria-label={`${progress.toFixed(1)} percent funded`}>
        <div
          className={`progress__fill ${justUpdated ? 'progress__fill--pulse' : ''}`}
          style={{ width: `${Math.min(progress, 100)}%` }}
        />
      </div>

      <div className="campaign__numbers">
        <Metric
          value={`${formatXlm(campaign.totalRaised)} XLM`}
          label={`raised of ${formatXlm(campaign.goal)} goal`}
          emphasis
        />
        <Metric value={`${progress.toFixed(1)}%`} label="funded" />
        <Metric
          value={String(campaign.contributorCount)}
          label={campaign.contributorCount === 1 ? 'backer' : 'backers'}
        />
        <Metric
          value={relativeTime(campaign.deadline)}
          label={campaign.ended ? 'deadline passed' : 'left to back it'}
        />
      </div>

      {!campaign.ended && !campaign.goalReached && (
        <p className="campaign__foot">{formatXlm(remaining)} XLM still needed to hit the goal.</p>
      )}
      {!campaign.ended && campaign.goalReached && (
        <p className="campaign__foot">
          Goal reached — contributions stay open until the deadline.
        </p>
      )}
      {campaign.ended && campaign.goalReached && !campaign.withdrawn && (
        <p className="campaign__foot">Campaign succeeded. The owner can now withdraw the funds.</p>
      )}
      {campaign.ended && campaign.goalReached && campaign.withdrawn && (
        <p className="campaign__foot">Campaign succeeded and the funds have been withdrawn.</p>
      )}
      {campaign.ended && !campaign.goalReached && (
        <p className="campaign__foot">
          Campaign missed its goal. Every backer can pull their contribution back.
        </p>
      )}
    </section>
  );
};

const Status = ({ campaign }: { campaign: CampaignState }) => {
  if (campaign.withdrawn) return <span className="pill pill--done">Withdrawn</span>;
  if (campaign.ended && campaign.goalReached) return <span className="pill pill--ok">Funded</span>;
  if (campaign.ended) return <span className="pill pill--fail">Refundable</span>;
  if (campaign.goalReached) return <span className="pill pill--ok">Goal reached</span>;
  return <span className="pill pill--live">Live</span>;
};

const Metric = ({
  value,
  label,
  emphasis,
}: {
  value: string;
  label: string;
  emphasis?: boolean;
}) => (
  <div className={`metric ${emphasis ? 'metric--lead' : ''}`}>
    <span className="metric__value">{value}</span>
    <span className="metric__label">{label}</span>
  </div>
);
