import { Link, Outlet } from 'react-router';

import classes from './Layout.module.scss';

export const Layout = () => {
  return (
    <div className={classes.Layout}>
      <Header />
      <div className={classes.content}>
        <Outlet />
      </div>
    </div>
  );
};

const Header = () => {
  return (
    <div className={classes.header}>
      <Link className={classes.homeLink} to='/'>
        <svg
          fill='none'
          height='16'
          stroke='currentColor'
          strokeLinecap='round'
          strokeLinejoin='round'
          strokeWidth='2'
          viewBox='0 0 24 24'
          width='16'
          xmlns='http://www.w3.org/2000/svg'>
          <path d='M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'></path>
          <polyline points='9 22 9 12 15 12 15 22'></polyline>
        </svg>
        <span>Home</span>
      </Link>
    </div>
  );
};
