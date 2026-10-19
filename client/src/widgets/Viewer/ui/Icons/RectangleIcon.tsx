import type React from 'react';

interface IconProps extends React.SVGProps<SVGSVGElement> {
  color?: string;
  size?: number | string;
}

export const RectangleIcon: React.FC<IconProps> = ({ size = 16, color = 'black', ...rest }) => {
  return (
    <svg fill={color} height={size} stroke='none' viewBox='0 0 24 24' width={size} xmlns='http://www.w3.org/2000/svg' {...rest}>
      <path
        clipRule='evenodd'
        d='M26 4H6C4.89543 4 4 4.89543 4 6V26C4 27.1046 4.89543 28 6 28H26C27.1046 28 28 27.1046 28 26V6C28 4.89543 27.1046 4 26 4ZM6 26V6H26V26H6Z'
        fillRule='evenodd'
        transform='scale(0.75 0.75)'
      />
    </svg>
  );
};
