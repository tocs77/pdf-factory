import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const CompareDiffIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
  return (
    <svg
      fill='none'
      height={size}
      stroke={color}
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='2'
      viewBox='0 0 24 24'
      width={size}
      xmlns='http://www.w3.org/2000/svg'
      {...rest}>
      {/* First document slightly offset */}
      <rect height='16' rx='1' width='12' x='5' y='3' />
      {/* Second document overlapping */}
      <rect height='16' rx='1' width='12' x='9' y='5' />
      {/* Diff indicator lines */}
      <line x1='12' x2='16' y1='9' y2='9' />
      <line x1='12' x2='18' y1='13' y2='13' />
      <line x1='12' x2='14' y1='17' y2='17' />
    </svg>
  );
};
