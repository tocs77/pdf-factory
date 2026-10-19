import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const TextAreaIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
  return (
    <svg
      fill={color}
      height={size}
      stroke='none'
      viewBox='0 0 24 24' // Original used 32x32, using common 24x24
      width={size}
      xmlns='http://www.w3.org/2000/svg'
      {...rest}>
      {/* Path from previous attempt, potentially scaled */}
      <g transform='scale(0.75 0.75)'>
        <path
          clipRule='evenodd'
          d='M4 30C2.89543 30 2 29.1046 2 28V4.40003C2 3.29546 2.89543 2.40002 4 2.40002H28C29.1046 2.40002 30 3.29545 30 4.40002V28C30 29.1046 29.1046 30 28 30H4ZM4 28L4 4.40002H28V28H4Z'
          fillRule='evenodd'
        />
        <path clipRule='evenodd' d='M8 10H24V12H8V10Z' fillRule='evenodd' />
        <path clipRule='evenodd' d='M8 14H24V16H8V14Z' fillRule='evenodd' />
        <path clipRule='evenodd' d='M8 18H16V20H8V18Z' fillRule='evenodd' />
      </g>
    </svg>
  );
};
