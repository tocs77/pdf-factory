import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const RectSelectionIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
  return (
    <svg
      fill='none'
      height={size}
      stroke={color}
      strokeDasharray='4 4'
      strokeLinecap='round'
      strokeLinejoin='round'
      strokeWidth='2'
      viewBox='0 0 24 24'
      width={size}
      xmlns='http://www.w3.org/2000/svg'
      {...rest}>
      <rect height='18' rx='2' ry='2' width='18' x='3' y='3'></rect>
    </svg>
  );
};
